// `jota users`: accounts from the server's command line (milestone 51), for
// scripts and for an admin who is locked out.

import fs from 'node:fs';

import { accountLogPath, onlyLogToFile } from '../lib/accountLog.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { hashPassword, passwordProblem } from '../lib/password.js';
import * as accounts from '../services/accounts.js';

const HELP = `Usage: jota users <command>

  list                              Show every account
  add <username or email> [--admin] [--use-existing-folder]
  reset <username or email>         New temporary password
  disable <username or email>       Block the account and sign it out
  enable <username or email>
  log                               Sign-ins and account changes, newest last
  hash                              Read a password from stdin and print its
                                    hash, for JOTA_ADMIN_PASSWORD_HASH

On a server only (JOTA_MODE=server).`;

function find(login: string | undefined): string {
  const user = accounts.findByLogin(login);
  if (!user) throw new Error(`no account called ${login ?? '(nothing given)'}`);
  return user.id;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) console.error('Type the password (it will be visible), then Enter and Ctrl+D:');
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.replace(/\r?\n$/, '');
}

export async function usersCommand(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const login = rest.find((a) => !a.startsWith('--'));
  if (command === 'hash') {
    const password = await readStdin();
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);
    console.log(await hashPassword(password));
    return 0;
  }
  if (!['list', 'log', 'add', 'reset', 'disable', 'enable'].includes(command)) {
    console.log(HELP);
    return command === undefined || command === 'help' ? 0 : 64;
  }
  if (getJotaMode() !== 'server') throw new Error('accounts only exist on a server: set JOTA_MODE=server and the same JOTA_HOME as the server');

  onlyLogToFile();

  if (command === 'log') {
    for (const file of [`${accountLogPath()}.1`, accountLogPath()]) if (fs.existsSync(file)) process.stdout.write(fs.readFileSync(file));
    return 0;
  }
  if (command === 'list') {
    for (const a of accounts.listAccounts()) {
      const notes = [a.role, a.disabled && 'disabled', a.temporary && (a.temporaryExpired ? 'temporary password expired' : 'temporary password')].filter(Boolean);
      console.log(`${a.username}${a.email ? ` <${a.email}>` : ''}  ${notes.join(', ')}  ${(a.usedBytes / 1024 / 1024).toFixed(1)} MB`);
    }
    return 0;
  }
  if (command === 'add') {
    if (!login) throw new Error('give a username or an email');
    const { account, temporaryPassword } = await accounts.createAccount({
      ...(login.includes('@') ? { email: login } : { username: login }),
      role: rest.includes('--admin') ? 'admin' : 'user',
      useExistingFolder: rest.includes('--use-existing-folder'),
    });
    console.log(`Added ${account.username}.${temporaryPassword ? ` Temporary password (7 days): ${temporaryPassword}` : ''}`);
    return 0;
  }
  const id = find(login);
  if (command === 'reset') console.log(`Temporary password (7 days): ${(await accounts.resetPassword(id)).temporaryPassword}`);
  else {
    const account = accounts.updateAccount(id, { disabled: command === 'disable' });
    console.log(`${account.username} is ${account.disabled ? 'disabled and signed out' : 'enabled; restart jota if they use an alert bot'}.`);
  }
  return 0;
}
