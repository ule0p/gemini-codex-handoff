import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const defaultHome = () => path.resolve(process.env.GEMINI_CODEX_HOME || fileURLToPath(new URL('../.local/', import.meta.url)));

export function readConfig(home = defaultHome()) {
  try { return JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { projects: {}, port: 43187 };
    throw error;
  }
}

export function writeConfig(config, home = defaultHome()) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const target = path.join(home, 'config.json');
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, target);
}

// Whole repositories only: the engine applies patches at the Git repository root.
// Accepting a subdirectory here would make the advertised project boundary false.
export function repositoryRoot(directory) {
  const real = fs.realpathSync.native(path.resolve(directory));
  if (!fs.statSync(real).isDirectory()) throw new Error('Project must be a directory.');
  const root = fs.realpathSync.native(execFileSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim());
  if (root !== real) throw new Error(`Choose the repository root: ${root}`);
  execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { windowsHide: true, stdio: 'ignore' });
  return root;
}

export function addProject(name, directory, home = defaultHome()) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) throw new Error('Project name must use 1–64 letters, digits, hyphens or underscores.');
  const config = readConfig(home);
  const root = repositoryRoot(directory);
  if (Object.hasOwn(config.projects, name) && config.projects[name] !== root) throw new Error('Remove the existing project name before assigning it to another repository.');
  Object.defineProperty(config.projects, name, { value: root, enumerable: true, writable: true, configurable: true });
  writeConfig(config, home);
  return { name, root };
}

export function publicOrigin(input) {
  const url = new URL(input);
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('The public URL must use HTTPS. HTTP is allowed only for loopback testing.');
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Use an origin URL without credentials, path, query or fragment.');
  return url.origin;
}
