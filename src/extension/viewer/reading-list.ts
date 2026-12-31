import type { FileCheck } from "./check";

// One per reader tab. Keep only the chosen File objects, never their contents
// or a reusable verification result. Equal filenames are independent entries.
export class ReadingList {
  private readonly entries: File[] = [];
  private index = -1;
  private selection = 0;

  constructor(
    private readonly check: (file: File) => Promise<FileCheck>,
    private readonly onSelect: (file: File | undefined) => void,
    private readonly onResult: (result: FileCheck) => void,
  ) {}

  get files(): readonly File[] { return this.entries; }
  get active(): number { return this.index; }

  async add(files: readonly File[]): Promise<void> {
    if (!files.length) return;
    const first = this.entries.length;
    for (const file of files) this.entries.push(file);
    await this.open(first);
  }

  async open(index: number): Promise<void> {
    const file = this.entries[index];
    if (!file) return;
    const current = ++this.selection;
    this.index = index;
    this.onSelect(file);
    let result: FileCheck;
    try {
      result = await this.check(file);
    } catch {
      result = { verdict: "UNKNOWN", reason: "Could not check this file. Select it again to retry." };
    }
    // Even two consecutive visits to the same file are distinct requests.
    if (current === this.selection) this.onResult(result);
  }

  async remove(index: number): Promise<void> {
    if (!this.entries[index]) return;
    this.entries.splice(index, 1);
    if (!this.entries.length) this.clear();
    else if (this.index === index) await this.open(Math.min(index, this.entries.length - 1));
    else if (index < this.index) this.index--;
  }

  clear(): void {
    this.selection++;
    this.entries.length = 0;
    this.index = -1;
    this.onSelect(undefined);
  }
}
