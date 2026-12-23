import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Digest } from "@hydra/contracts";
import { digest } from "@hydra/parsing";

function syncDirectory(dir: string) {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class Files {
  constructor(private readonly root: string) {}
  private checkRoot() {
    if (!lstatSync(this.root).isDirectory()) throw Error("Invalid evidence directory");
  }
  read(hash: string) {
    this.checkRoot();
    const path = join(this.root, Digest.parse(hash));
    if (!lstatSync(path).isFile()) throw Error("Invalid evidence file");
    const bytes = readFileSync(path);
    if (digest(bytes) !== hash) throw Error("Corrupt evidence file");
    return bytes;
  }
  publish(files: Map<string, Buffer>) {
    if (!existsSync(this.root)) {
      mkdirSync(this.root, { mode: 0o700 });
      syncDirectory(join(this.root, ".."));
    }
    this.checkRoot();
    for (const [hash, bytes] of files) {
      const path = join(this.root, Digest.parse(hash));
      if (!existsSync(path)) {
        const tmp = join(this.root, ".tmp-" + randomUUID());
        const fd = openSync(tmp, "wx", 0o600);
        try {
          try {
            writeFileSync(fd, bytes);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
          linkSync(tmp, path);
        } finally {
          unlinkSync(tmp);
        }
      }
      if (!this.read(hash).equals(bytes)) throw Error("Evidence mismatch");
    }
    syncDirectory(this.root);
  }
  cleanup(keep: Set<string>, graceMs: number) {
    if (!Number.isSafeInteger(graceMs) || graceMs <= 0) throw Error("Invalid grace period");
    if (!existsSync(this.root)) return 0;
    this.checkRoot();
    const cutoff = Date.now() - graceMs;
    let removed = 0;
    for (const name of readdirSync(this.root)) {
      if (keep.has(name) || !/^(?:[a-f0-9]{64}|\.tmp-[a-f0-9-]{36})$/.test(name)) continue;
      const path = join(this.root, name);
      const stat = lstatSync(path);
      if (stat.isFile() && stat.mtimeMs < cutoff) {
        unlinkSync(path);
        removed++;
      }
    }
    return removed;
  }
}
