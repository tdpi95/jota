// The local-mode login service and app-menu entry (milestone 41, PLAN.md
// "Local mode"). Replaces the Electron tray as what keeps the server (and so
// auto sync, and later bot alerts) alive after the window closes:
//
// - Linux: a systemd --user unit (`jota.service`), or an XDG autostart entry
//   where there's no systemd user manager; app menu: `jota.desktop`.
// - macOS: a LaunchAgent (`com.jota.server`); app menu: `~/Applications/Jota.app`.
// - Windows: a logon task in Task Scheduler (`Jota`) run through a hidden
//   VBScript so no console window shows; app menu: a Start-menu shortcut.
//
// Everything is per-user, no admin rights. Install also removes what the
// Electron app left for the same jobs (its login item, its desktop entry).
// The `render*` functions are pure, so tests can check the generated files
// without touching the OS.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appIconPath, launcherInvocation, logsDir, serveInvocation, type Invocation } from './launcher.js';
import { getServerHome } from './jotaHome.js';

export const SERVICE_NAME = 'jota';
export const MAC_LABEL = 'com.jota.server';
export const WINDOWS_TASK_NAME = 'Jota';
/** Marks files we wrote, so uninstall never deletes someone else's. */
export const OWNER_MARKER = 'X-Jota-Launcher=1';

/** Env vars a login service passes through to `jota serve`, when set.
 * PATH too: a service manager's own PATH can be thinner than the shell's
 * (systemd --user, launchd), and git has to be found for history/undo. */
const PASSTHROUGH_ENV = ['JOTA_HOME', 'JOTA_PORT', 'JOTA_LAUNCHER', 'JOTA_MAX_UPLOAD_MB', 'CLIENT_DIST_DIR', ...(process.platform === 'win32' ? [] : ['PATH'])];

export function passthroughEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PASSTHROUGH_ENV) if (env[key]) out[key] = env[key] as string;
  return out;
}

function run(command: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
  return { ok: result.status === 0 && !result.error, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function removeIfOurs(file: string): boolean {
  try {
    if (fs.readFileSync(file, 'utf8').includes(OWNER_MARKER)) {
      fs.rmSync(file, { force: true });
      return true;
    }
  } catch {
    /* missing or unreadable: nothing to do */
  }
  return false;
}

function writeFile(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// --- Linux ------------------------------------------------------------------

function xdgConfigHome(): string {
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}
function xdgDataHome(): string {
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}
export function systemdUnitPath(): string {
  return path.join(xdgConfigHome(), 'systemd', 'user', `${SERVICE_NAME}.service`);
}
function autostartPath(): string {
  return path.join(xdgConfigHome(), 'autostart', 'jota-server.desktop');
}
function linuxDesktopEntryPath(): string {
  return path.join(xdgDataHome(), 'applications', 'jota.desktop');
}
/** Where the Electron AppImage's "Add to applications menu" put its icon. */
function electronLinuxIconPath(): string {
  return path.join(xdgDataHome(), 'icons', 'hicolor', '512x512', 'apps', 'jota.png');
}

/** Quotes one word for a systemd ExecStart= / Environment= line. */
function systemdQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
}

export function renderSystemdUnit(inv: Invocation, env: Record<string, string>): string {
  return [
    `# ${OWNER_MARKER}`,
    '[Unit]',
    'Description=Jota local server',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${[inv.command, ...inv.args].map(systemdQuote).join(' ')}`,
    ...Object.entries(env).map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`),
    'Restart=on-failure',
    'RestartSec=5',
    // `jota serve` exits 2 when another program holds the port: retrying won't help.
    'RestartPreventExitStatus=2',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** Quotes one argument of a desktop entry's Exec= key (Desktop Entry spec). */
function desktopExecQuote(value: string): string {
  return `"${value.replace(/[\\"`$]/g, (c) => `\\${c}`).replace(/%/g, '%%')}"`;
}

export function renderDesktopEntry(opts: { name: string; comment: string; inv: Invocation; icon: string | null; autostart?: boolean; env?: Record<string, string> }): string {
  const envPrefix = opts.env && Object.keys(opts.env).length > 0 ? ['env', ...Object.entries(opts.env).map(([k, v]) => `${k}=${v}`)] : [];
  const exec = [...envPrefix, opts.inv.command, ...opts.inv.args].map(desktopExecQuote).join(' ');
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${opts.name}`,
    `Comment=${opts.comment}`,
    `Exec=${exec}`,
    ...(opts.icon ? [`Icon=${opts.icon}`] : []),
    'Terminal=false',
    'Categories=Office;',
    ...(opts.autostart ? ['X-GNOME-Autostart-enabled=true', 'NoDisplay=true'] : []),
    OWNER_MARKER,
    '',
  ];
  return lines.join('\n');
}

function hasSystemdUser(): boolean {
  return run('systemctl', ['--user', 'show-environment']).ok;
}

function linuxIsInstalled(): boolean {
  if (fs.existsSync(systemdUnitPath())) {
    return run('systemctl', ['--user', 'is-enabled', `${SERVICE_NAME}.service`]).stdout.trim() === 'enabled';
  }
  return fs.existsSync(autostartPath());
}

function linuxInstall(startNow: boolean): void {
  const env = passthroughEnv();
  if (hasSystemdUser()) {
    writeFile(systemdUnitPath(), renderSystemdUnit(serveInvocation(), env));
    run('systemctl', ['--user', 'daemon-reload']);
    const enabled = run('systemctl', ['--user', 'enable', ...(startNow ? ['--now'] : []), `${SERVICE_NAME}.service`]);
    if (!enabled.ok) throw new Error(`systemctl --user enable failed: ${enabled.stderr.trim()}`);
    return;
  }
  writeFile(autostartPath(), renderDesktopEntry({ name: 'Jota server', comment: 'Starts the Jota server at login', inv: serveInvocation(), icon: null, autostart: true, env }));
}

function linuxUninstall(stopNow: boolean): void {
  if (fs.existsSync(systemdUnitPath())) {
    run('systemctl', ['--user', 'disable', ...(stopNow ? ['--now'] : []), `${SERVICE_NAME}.service`]);
    fs.rmSync(systemdUnitPath(), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
  }
  fs.rmSync(autostartPath(), { force: true });
}

function refreshLinuxDesktopDb(): void {
  run('update-desktop-database', [path.dirname(linuxDesktopEntryPath())]);
}

function linuxInstallAppMenuEntry(): string[] {
  const notes: string[] = [];
  const file = linuxDesktopEntryPath();
  if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(OWNER_MARKER)) {
    notes.push(`replaced the Electron app's menu entry (${file})`);
    // Its icon only ever served that entry.
    if (fs.existsSync(electronLinuxIconPath())) {
      fs.rmSync(electronLinuxIconPath(), { force: true });
      run('gtk-update-icon-cache', ['-f', '-t', path.join(xdgDataHome(), 'icons', 'hicolor')]);
    }
  }
  writeFile(file, renderDesktopEntry({ name: 'Jota', comment: 'Journal + Tasks, in plain markdown', inv: launcherInvocation(['open']), icon: appIconPath() }));
  refreshLinuxDesktopDb();
  return notes;
}

function linuxRemoveAppMenuEntry(): void {
  if (removeIfOurs(linuxDesktopEntryPath())) refreshLinuxDesktopDb();
}

// --- macOS ------------------------------------------------------------------

function macPlistPath(): string {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
}
function macAppBundlePath(): string {
  return path.join(os.homedir(), 'Applications', 'Jota.app');
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderLaunchAgentPlist(inv: Invocation, env: Record<string, string>, logFile: string): string {
  const args = [inv.command, ...inv.args].map((a) => `    <string>${xmlEscape(a)}</string>`).join('\n');
  const envEntries = Object.entries(env)
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${OWNER_MARKER} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MAC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logFile)}</string>
</dict>
</plist>
`;
}

function macDomain(): string {
  return `gui/${process.getuid?.() ?? 501}`;
}

function macInstall(startNow: boolean): void {
  const plist = macPlistPath();
  // The service's own stdout is the launchd log; `jota serve` also writes logs/server.log.
  writeFile(plist, renderLaunchAgentPlist(serveInvocation(), passthroughEnv(), path.join(logsDir(), 'launchd.log')));
  if (startNow) {
    run('launchctl', ['bootout', `${macDomain()}/${MAC_LABEL}`]);
    const booted = run('launchctl', ['bootstrap', macDomain(), plist]);
    if (!booted.ok) throw new Error(`launchctl bootstrap failed: ${booted.stderr.trim()}`);
  }
}

function macUninstall(stopNow: boolean): void {
  if (stopNow) run('launchctl', ['bootout', `${macDomain()}/${MAC_LABEL}`]);
  removeIfOurs(macPlistPath());
}

function macInstallAppMenuEntry(): string[] {
  const bundle = macAppBundlePath();
  const inv = launcherInvocation(['open']);
  const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  writeFile(path.join(bundle, 'Contents', 'MacOS', 'Jota'), `#!/bin/sh\n# ${OWNER_MARKER}\nexec ${[inv.command, ...inv.args].map(shQuote).join(' ')}\n`);
  fs.chmodSync(path.join(bundle, 'Contents', 'MacOS', 'Jota'), 0o755);
  writeFile(
    path.join(bundle, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Jota</string>
  <key>CFBundleIdentifier</key><string>com.jota.launcher</string>
  <key>CFBundleExecutable</key><string>Jota</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`,
  );
  // Electron's login item (SMAppService / login items list), best effort.
  run('osascript', ['-e', 'tell application "System Events" to delete (every login item whose name is "Jota")']);
  return [];
}

function macRemoveAppMenuEntry(): void {
  const script = path.join(macAppBundlePath(), 'Contents', 'MacOS', 'Jota');
  if (fs.existsSync(script) && fs.readFileSync(script, 'utf8').includes(OWNER_MARKER)) {
    fs.rmSync(macAppBundlePath(), { recursive: true, force: true });
  }
}

// --- Windows ----------------------------------------------------------------

function windowsHiddenRunnerPath(): string {
  return path.join(getServerHome(), 'jota-hidden.vbs');
}
function windowsStartMenuShortcut(): string {
  return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Jota.lnk');
}

/** A VBScript that runs Node + the CLI with no console window and passes its
 * own arguments through (`serve`, `open`). Exits with jota's exit code, so
 * Task Scheduler's restart-on-failure sees a crash. */
export function renderWindowsHiddenRunner(inv: Invocation, env: Record<string, string>): string {
  const vbsString = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const quotedBase = [inv.command, ...inv.args].map((a) => `""${a.replace(/"/g, '""""')}""`).join(' ');
  return [
    `' ${OWNER_MARKER}`,
    'Set sh = CreateObject("WScript.Shell")',
    ...Object.entries(env).map(([k, v]) => `sh.Environment("PROCESS")(${vbsString(k)}) = ${vbsString(v)}`),
    `cmd = "${quotedBase}"`,
    'For Each a In WScript.Arguments',
    '  cmd = cmd & " """ & a & """"',
    'Next',
    'WScript.Quit sh.Run(cmd, 0, True)',
    '',
  ].join('\r\n');
}

export function renderWindowsTaskXml(userId: string, runnerPath: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<!-- ${OWNER_MARKER} -->
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Jota local server</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>${xmlEscape(userId)}</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>${xmlEscape(userId)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>5</Count></RestartOnFailure>
    <Hidden>true</Hidden>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>wscript.exe</Command><Arguments>"${xmlEscape(runnerPath)}" serve</Arguments></Exec>
  </Actions>
</Task>
`;
}

function windowsUserId(): string {
  return process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : (process.env.USERNAME ?? os.userInfo().username);
}

function windowsWriteRunner(): string {
  const runner = windowsHiddenRunnerPath();
  // Node + CLI without `serve`: the task and the shortcut each add their own subcommand.
  const base = serveInvocation();
  writeFile(runner, renderWindowsHiddenRunner({ command: base.command, args: base.args.slice(0, -1) }, passthroughEnv()));
  return runner;
}

function windowsInstall(startNow: boolean): void {
  const runner = windowsWriteRunner();
  const xmlFile = path.join(os.tmpdir(), `jota-task-${process.pid}.xml`);
  // Task Scheduler expects UTF-16 LE with a BOM for an XML that says UTF-16.
  writeFile(xmlFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(renderWindowsTaskXml(windowsUserId(), runner), 'utf16le')]));
  try {
    const created = run('schtasks', ['/Create', '/TN', WINDOWS_TASK_NAME, '/XML', xmlFile, '/F']);
    if (!created.ok) throw new Error(`schtasks /Create failed: ${(created.stderr || created.stdout).trim()}`);
  } finally {
    fs.rmSync(xmlFile, { force: true });
  }
  if (startNow) run('schtasks', ['/Run', '/TN', WINDOWS_TASK_NAME]);
}

function windowsIsInstalled(): boolean {
  return run('schtasks', ['/Query', '/TN', WINDOWS_TASK_NAME]).ok;
}

function windowsUninstall(stopNow: boolean): void {
  if (stopNow) run('schtasks', ['/End', '/TN', WINDOWS_TASK_NAME]);
  run('schtasks', ['/Delete', '/TN', WINDOWS_TASK_NAME, '/F']);
}

function powershell(script: string): boolean {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]).ok;
}

function windowsInstallAppMenuEntry(): string[] {
  const runner = windowsWriteRunner();
  const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
  powershell(
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(windowsStartMenuShortcut())}); ` +
      `$s.TargetPath = 'wscript.exe'; $s.Arguments = ${psQuote(`"${runner}" open`)}; $s.Description = 'Jota'; $s.Save()`,
  );
  // Electron's login item: a value under HKCU\...\Run pointing at Jota.exe.
  const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const notes: string[] = [];
  for (const line of run('reg', ['query', runKey]).stdout.split(/\r?\n/)) {
    const match = /^\s+(.+?)\s+REG_\w+\s+(.*)$/.exec(line);
    if (match && /\\Jota\.exe/i.test(match[2])) {
      run('reg', ['delete', runKey, '/v', match[1], '/f']);
      notes.push(`removed the Electron app's login item (${match[1]})`);
    }
  }
  return notes;
}

function windowsRemoveAppMenuEntry(): void {
  fs.rmSync(windowsStartMenuShortcut(), { force: true });
  removeIfOurs(windowsHiddenRunnerPath());
}

// --- Public API -------------------------------------------------------------

export function isLoginServiceInstalled(): boolean {
  if (process.platform === 'linux') return linuxIsInstalled();
  if (process.platform === 'darwin') return fs.existsSync(macPlistPath());
  if (process.platform === 'win32') return windowsIsInstalled();
  return false;
}

/** Registers `jota serve` to start at login. `startNow` also starts it. */
export function installLoginService(startNow: boolean): void {
  fs.mkdirSync(logsDir(), { recursive: true });
  if (process.platform === 'linux') linuxInstall(startNow);
  else if (process.platform === 'darwin') macInstall(startNow);
  else if (process.platform === 'win32') windowsInstall(startNow);
  else throw new Error(`unsupported platform ${process.platform}`);
}

/** Unregisters it. `stopNow` also stops a running service instance. */
export function uninstallLoginService(stopNow: boolean): void {
  if (process.platform === 'linux') linuxUninstall(stopNow);
  else if (process.platform === 'darwin') macUninstall(stopNow);
  else if (process.platform === 'win32') windowsUninstall(stopNow);
}

/** Adds the app-menu entry that runs `jota open`, and removes the Electron
 * app's login item / menu entry. Returns human-readable notes of what was
 * removed. */
export function installAppMenuEntry(): string[] {
  if (process.platform === 'linux') return linuxInstallAppMenuEntry();
  if (process.platform === 'darwin') return macInstallAppMenuEntry();
  if (process.platform === 'win32') return windowsInstallAppMenuEntry();
  return [];
}

/** Starts the installed service now (used by `jota open`). False if it couldn't. */
export function startLoginService(): boolean {
  if (process.platform === 'linux') {
    if (fs.existsSync(systemdUnitPath())) return run('systemctl', ['--user', 'start', `${SERVICE_NAME}.service`]).ok;
    return false; // autostart entries only run at login
  }
  if (process.platform === 'darwin') return run('launchctl', ['kickstart', `${macDomain()}/${MAC_LABEL}`]).ok;
  if (process.platform === 'win32') return run('schtasks', ['/Run', '/TN', WINDOWS_TASK_NAME]).ok;
  return false;
}

/** Stops a running service instance without unregistering it. */
export function stopLoginService(): void {
  if (process.platform === 'linux' && fs.existsSync(systemdUnitPath())) run('systemctl', ['--user', 'stop', `${SERVICE_NAME}.service`]);
  else if (process.platform === 'darwin') run('launchctl', ['kill', 'SIGTERM', `${macDomain()}/${MAC_LABEL}`]);
  else if (process.platform === 'win32') run('schtasks', ['/End', '/TN', WINDOWS_TASK_NAME]);
}

export function removeAppMenuEntry(): void {
  if (process.platform === 'linux') linuxRemoveAppMenuEntry();
  else if (process.platform === 'darwin') macRemoveAppMenuEntry();
  else if (process.platform === 'win32') windowsRemoveAppMenuEntry();
}
