// Compiles every contract under contracts/ (library and mocks) with the
// QuantumCoin Solidity compiler and writes NAME.abi / NAME.bin /
// NAME.bin-runtime artifacts to build/, which the tests load.

const fs = require("node:fs");
const path = require("node:path");
const qcSolc = require("./qc-solc");

const root = path.resolve(__dirname, "..");

function findSources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return findSources(full);
    return entry.name.endsWith(".sol") ? [full] : [];
  });
}

const sources = findSources(path.join(root, "contracts"));
const output = qcSolc.compile(sources);

// Contract names must be unique, since artifacts are keyed by name.
const seen = new Map();
for (const file of Object.keys(output.contracts || {})) {
  for (const name of Object.keys(output.contracts[file])) {
    if (seen.has(name)) throw new Error(`duplicate contract name ${name} in ${seen.get(name)} and ${file}`);
    seen.set(name, file);
  }
}

const outDir = path.join(root, "build");
fs.rmSync(outDir, { recursive: true, force: true });
const written = qcSolc.writeArtifacts(output, outDir);

// Interfaces and abstract contracts have no bytecode; write their ABI only, so
// tests can talk to contracts through them (e.g. ITransparentUpgradeableProxy).
let abiOnly = 0;
for (const file of Object.keys(output.contracts || {})) {
  for (const [name, contract] of Object.entries(output.contracts[file])) {
    if (written.includes(name)) continue;
    fs.writeFileSync(path.join(outDir, `${name}.abi`), JSON.stringify(contract.abi));
    abiOnly++;
  }
}
console.log(
  `compiled ${sources.length} files, wrote ${written.length} artifacts and ${abiOnly} ABI-only interfaces (${qcSolc.compilerVersion()})`
);
