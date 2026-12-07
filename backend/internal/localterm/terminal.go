package localterm

import (
	"bytes"
	"errors"
	"io"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"unicode/utf8"

	gossh "golang.org/x/crypto/ssh"
	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"
)

var (
	ErrTerminalClosed        = errors.New("local terminal closed")
	ErrTerminalBusy          = errors.New("local terminal busy")
	ErrTerminalInputEncoding = errors.New("当前终端编码无法表示这段输入，请切换到支持这些字符的编码")
)

const MaxTerminalInput = 128 * 1024

type Terminal struct {
	Output    io.Reader
	cmd       *exec.Cmd
	stdin     io.WriteCloser
	output    *io.PipeWriter
	charset   encoding.Encoding
	isWindows bool
	commands  chan func() error
	done      chan struct{}
	closeOnce sync.Once
}

func OpenTerminal(shell string, rows, cols int, encodingName string) (*Terminal, error) {
	if rows <= 0 || cols <= 0 || rows > 512 || cols > 512 {
		return nil, errors.New("invalid terminal size")
	}

	var charset encoding.Encoding
	switch strings.ToLower(strings.TrimSpace(encodingName)) {
	case "", "utf-8", "utf8":
		if runtime.GOOS == "windows" && (encodingName == "" || strings.EqualFold(encodingName, "gbk")) {
			// Traditional Windows cmd.exe uses GBK (code page 936) by default in Chinese locales.
			charset = simplifiedchinese.GBK
		}
	case "gbk":
		charset = simplifiedchinese.GBK
	case "gb18030":
		charset = simplifiedchinese.GB18030
	default:
		return nil, errors.New("不支持的终端编码")
	}

	cmd := prepareCommand(shell)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		return nil, err
	}

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		_ = stderr.Close()
		return nil, err
	}

	pr, pw := io.Pipe()
	t := &Terminal{
		cmd:       cmd,
		stdin:     stdin,
		output:    pw,
		charset:   charset,
		isWindows: runtime.GOOS == "windows",
		commands:  make(chan func() error, 32),
		done:      make(chan struct{}),
	}

	if charset != nil {
		t.Output = transform.NewReader(pr, charset.NewDecoder())
	} else {
		t.Output = pr
	}

	var wg sync.WaitGroup
	wg.Add(2)
	copyStream := func(src io.Reader) {
		defer wg.Done()
		buf := make([]byte, 4096)
		for {
			n, err := src.Read(buf)
			if n > 0 {
				if _, werr := pw.Write(buf[:n]); werr != nil {
					return
				}
			}
			if err != nil {
				return
			}
		}
	}
	go copyStream(stdout)
	go copyStream(stderr)

	go func() {
		wg.Wait()
		_ = cmd.Wait()
		_ = pw.Close()
	}()

	go t.runLoop()

	return t, nil
}

func (t *Terminal) runLoop() {
	defer t.Close()
	for {
		select {
		case <-t.done:
			return
		case fn, ok := <-t.commands:
			if !ok {
				return
			}
			if err := fn(); err != nil {
				return
			}
		}
	}
}

func (t *Terminal) OutputReader() io.Reader {
	return t.Output
}

func (t *Terminal) SSHClient() *gossh.Client {
	return nil
}

func (t *Terminal) Send(input []byte) error {
	if len(input) > MaxTerminalInput {
		return errors.New("input too large")
	}
	select {
	case <-t.done:
		return ErrTerminalClosed
	default:
	}

	data := input
	if t.isWindows {
		data = normalizeCRLF(data)
	}

	if t.charset != nil {
		if !utf8.Valid(data) {
			return ErrTerminalInputEncoding
		}
		encoded, err := t.charset.NewEncoder().Bytes(data)
		if err != nil {
			return ErrTerminalInputEncoding
		}
		data = encoded
	}

	return t.enqueue(func() error {
		_, err := t.stdin.Write(data)
		return err
	})
}

func (t *Terminal) SendRaw(input []byte) error {
	if len(input) > MaxTerminalInput {
		return errors.New("input too large")
	}
	select {
	case <-t.done:
		return ErrTerminalClosed
	default:
	}

	data := input
	if t.isWindows {
		data = normalizeCRLF(data)
	}

	return t.enqueue(func() error {
		_, err := t.stdin.Write(data)
		return err
	})
}

func (t *Terminal) Resize(_rows, _cols int) error {
	select {
	case <-t.done:
		return ErrTerminalClosed
	default:
		return nil
	}
}

func (t *Terminal) Close() {
	t.closeOnce.Do(func() {
		close(t.done)
		if t.stdin != nil {
			_ = t.stdin.Close()
		}
		if t.cmd != nil && t.cmd.Process != nil {
			_ = t.cmd.Process.Kill()
		}
		if t.output != nil {
			_ = t.output.Close()
		}
	})
}

func (t *Terminal) enqueue(fn func() error) error {
	select {
	case <-t.done:
		return ErrTerminalClosed
	case t.commands <- fn:
		return nil
	default:
		return ErrTerminalBusy
	}
}

func normalizeCRLF(input []byte) []byte {
	var buf bytes.Buffer
	for i := 0; i < len(input); i++ {
		b := input[i]
		if b == '\r' {
			buf.WriteByte('\r')
			if i+1 == len(input) || input[i+1] != '\n' {
				buf.WriteByte('\n')
			}
		} else {
			buf.WriteByte(b)
		}
	}
	return buf.Bytes()
}
