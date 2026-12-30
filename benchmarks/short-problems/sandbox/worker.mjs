// Runs model-written Python inside WebAssembly, in a node process that cannot write files, start programs or use the network.
import net from 'node:net'; import fs from 'node:fs'; import readline from 'node:readline';
const no=()=>{throw new Error('no network')}; net.Socket.prototype.connect=no; net.Server.prototype.listen=no; globalThis.fetch=no;
// Pyodide only needs the table of file-mode constants from here, which the permission model blocks along with everything else.
process.binding=n=>{ if(n==='constants') return {fs:{...fs.constants}}; throw new Error('blocked'); };
const { loadPyodide } = await import('pyodide');
const py = await loadPyodide({ jsglobals: {}, stdout(){}, stderr(){} });
process.stdout.write('ready\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { code } = JSON.parse(line); let out;
  const ns = py.toPy({ __name__: 'solution' });
  try { py.runPython(code, { globals: ns }); out = { ok: true }; }
  catch (e) { out = { ok: false, err: String(e.message).trim().split('\n').pop().slice(0, 160) }; }
  ns.destroy(); process.stdout.write(JSON.stringify(out) + '\n');
}
