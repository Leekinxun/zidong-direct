//go:build windows

package localterm

import (
	"os/exec"
	"syscall"
)

func prepareCommand(shell string) *exec.Cmd {
	if shell == "powershell" {
		cmd := exec.Command("powershell.exe", "-NoLogo")
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		return cmd
	}
	cmd := exec.Command("cmd.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}
