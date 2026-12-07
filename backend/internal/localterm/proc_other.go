//go:build !windows

package localterm

import (
	"os"
	"os/exec"
)

func prepareCommand(shell string) *exec.Cmd {
	if shell != "" && shell != "cmd" && shell != "powershell" {
		return exec.Command(shell)
	}
	sh := os.Getenv("SHELL")
	if sh == "" {
		sh = "/bin/sh"
	}
	return exec.Command(sh)
}
