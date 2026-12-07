package localterm

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestLocalTerminalExecution(t *testing.T) {
	term, err := OpenTerminal("", 24, 80, "utf-8")
	if err != nil {
		t.Fatalf("OpenTerminal failed: %v", err)
	}
	defer term.Close()

	if term.OutputReader() == nil {
		t.Fatal("OutputReader should not be nil")
	}

	if term.SSHClient() != nil {
		t.Fatal("local terminal should not have SSHClient")
	}

	// Send an echo command
	err = term.Send([]byte("echo LOCAL_TERM_OK\n"))
	if err != nil {
		t.Fatalf("term.Send failed: %v", err)
	}

	buf := make([]byte, 1024)
	out := bytes.Buffer{}
	readDone := make(chan struct{})

	go func() {
		for {
			n, err := term.OutputReader().Read(buf)
			if n > 0 {
				out.Write(buf[:n])
				if strings.Contains(out.String(), "LOCAL_TERM_OK") {
					close(readDone)
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()

	select {
	case <-readDone:
		// success
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for output, got %q", out.String())
	}

	term.Close()
	if err := term.Send([]byte("after close")); err == nil {
		t.Fatal("expected error after close, got nil")
	}
}
