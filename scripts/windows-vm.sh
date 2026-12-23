#!/usr/bin/env bash
# A Windows 11 (Enterprise evaluation) virtual machine for testing Notebook, in docker (dockurr/windows).
#   windows-vm.sh start            create it the first time (downloads from Microsoft, installs itself), or start it
#   windows-vm.sh run  'COMMAND'   PowerShell as `tester`, a normal user       (admin: as the administrator)
#   windows-vm.sh in   LOCAL REMOTE | out REMOTE LOCAL                          files, to and from tester
#   windows-vm.sh stop             shut Windows down; the disk stays
# Everything it keeps is in $VM. Watch the screen at http://127.0.0.1:8006. Delete the disk by hand to start over.
set -euo pipefail
VM=${NOTEBOOK_VM:-$HOME/VMs/notebook-windows}
NAME=notebook-windows
SSH=(-i "$VM/key" -o UserKnownHostsFile="$VM/known_hosts" -o StrictHostKeyChecking=accept-new
  -o IdentitiesOnly=yes -o ConnectTimeout=10 -o LogLevel=ERROR)

prepare() {
  umask 077
  mkdir -p "$VM"/{storage,share,oem}
  chmod 700 "$VM"
  [ -s "$VM/password" ] || echo "Nb1-$(openssl rand -hex 12)" >"$VM/password"
  [ -s "$VM/key" ] || ssh-keygen -q -t ed25519 -N '' -f "$VM/key"
  printf 'PASSWORD=%s\n' "$(cat "$VM/password")" >"$VM/env"
  cp "$VM/key.pub" "$VM/oem/authorized_keys"
  cp "$VM/password" "$VM/oem/password.txt"
  # Run once by Windows at the first sign-in: a normal user, and an SSH server that takes only our key.
  cat >"$VM/oem/setup.ps1" <<'PS'
$ErrorActionPreference = 'Stop'
$password = ConvertTo-SecureString (Get-Content C:\OEM\password.txt -TotalCount 1) -AsPlainText -Force
New-LocalUser -Name tester -Password $password -PasswordNeverExpires
Add-LocalGroupMember -SID S-1-5-32-545 -Member tester
powercfg /change standby-timeout-ac 0
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service sshd -StartupType Automatic
Start-Service sshd
$ssh = "$env:ProgramData\ssh"
Copy-Item C:\OEM\authorized_keys "$ssh\authorized_keys"
icacls "$ssh\authorized_keys" /inheritance:r /grant '*S-1-5-32-544:F' '*S-1-5-18:F'
$config = Get-Content "$ssh\sshd_config" | Where-Object { $_ -notmatch '^Match Group administrators|administrators_authorized_keys|AuthorizedKeysFile|PasswordAuthentication' }
@('AuthorizedKeysFile __PROGRAMDATA__/ssh/authorized_keys', 'PasswordAuthentication no') + $config | Set-Content "$ssh\sshd_config"
New-ItemProperty HKLM:\SOFTWARE\OpenSSH -Name DefaultShell -Value "$PSHOME\powershell.exe" -PropertyType String -Force
New-NetFirewallRule -Name notebook-ssh -DisplayName 'SSH for tests' -Direction Inbound -Protocol TCP -LocalPort 22 -Action Allow
Restart-Service sshd
Remove-Item C:\OEM\password.txt
'setup done'
PS
  printf '@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File C:\\OEM\\setup.ps1\r\n' >"$VM/oem/install.bat"
}

remote() { # USER COMMAND
  local code
  # Errors are piped into the output: on their own they arrive as XML.
  code=$(printf '$ProgressPreference="SilentlyContinue"\ntry { & {\n%s\n} 2>&1 | Out-String -Stream -Width 200 } catch { $_ | Out-String; exit 1 }\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }' "$2" | iconv -t UTF-16LE | base64 -w0)
  ssh "${SSH[@]}" -p 2222 "$1@127.0.0.1" "powershell -NoProfile -NonInteractive -EncodedCommand $code"
}

case "${1:-}" in
  start)
    if ! docker container inspect "$NAME" >/dev/null 2>&1; then
      prepare
      docker create --name "$NAME" --device=/dev/kvm --stop-timeout 120 \
        -p 127.0.0.1:2222:22 -p 127.0.0.1:8006:8006 \
        -e VERSION=11e -e CPU_CORES=8 -e RAM_SIZE=12G -e DISK_SIZE=64G -e NETWORK=user -e USER_PORTS=22 \
        --env-file "$VM/env" -v "$VM/storage:/storage" -v "$VM/share:/shared" -v "$VM/oem:/oem" \
        dockurr/windows >/dev/null
    fi
    docker start "$NAME" >/dev/null
    echo 'Waiting for Windows (the first install takes a while; watch http://127.0.0.1:8006)'
    for _ in $(seq 360); do
      if remote tester 'exit 0' >/dev/null 2>&1; then echo ready; exit 0; fi
      [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || break
      sleep 10
    done
    echo "Windows did not answer. See: docker logs $NAME" >&2
    exit 1
    ;;
  run) remote tester "$2" ;;
  admin) remote Docker "$2" ;;
  in) scp -r "${SSH[@]}" -P 2222 "$2" "tester@127.0.0.1:$3" ;;
  out) scp -r "${SSH[@]}" -P 2222 "tester@127.0.0.1:$2" "$3" ;;
  stop) docker stop "$NAME" >/dev/null && echo stopped ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
