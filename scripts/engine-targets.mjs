/** SSE4.2 and older, which every x64 machine since 2009 has, as Blood and Zig spell it. */
const X64 = { blood: 'x86-64-v2', zig: 'x86_64_v2' };
const WINDOWS_LIBRARIES = ['-lapi-ms-win-core-synch-l1-2-0', '-lws2_32', '-lbcrypt', '-lntdll'];

/** What Blood and Zig call each platform the package ships an engine for. */
export const TARGETS = {
  'linux-x64': { blood: 'x86_64-unknown-linux-gnu', zig: 'x86_64-linux-gnu.2.28', cpu: X64 },
  'linux-arm64': { blood: 'aarch64-unknown-linux-gnu', zig: 'aarch64-linux-gnu.2.28' },
  'linux-x64-musl': { blood: 'x86_64-unknown-linux-gnu', zig: 'x86_64-linux-musl', cpu: X64 },
  'linux-arm64-musl': { blood: 'aarch64-unknown-linux-gnu', zig: 'aarch64-linux-musl' },
  'darwin-x64': { blood: 'x86_64-apple-darwin', zig: 'x86_64-macos.13.0', cpu: X64 },
  'darwin-arm64': { blood: 'aarch64-apple-darwin', zig: 'aarch64-macos.13.0' },
  'win32-x64': { blood: 'x86_64-pc-windows-msvc', zig: 'x86_64-windows-gnu', cpu: X64, link: WINDOWS_LIBRARIES },
};

/** The names that `src/platform/engine.ts` looks for. */
export const engineName = (target) => `scip-engine-${target}${target.startsWith('win32') ? '.exe' : ''}`;
