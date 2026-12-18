export interface EditorLruEntry<T> {
  value: T;
  rev: number;
  dirty: boolean;
}

export class EditorLru<T> {
  private readonly entries = new Map<string, EditorLruEntry<T>>();
  private active: string | null = null;

  constructor(private readonly limit: number) {}

  get size(): number {
    return this.entries.size;
  }

  get(tabId: string, rev: number): T | null {
    const entry = this.entries.get(tabId);
    if (!entry || entry.rev !== rev) return null;
    this.touch(tabId, entry);
    return entry.value;
  }

  read(tabId: string): T | null {
    const entry = this.entries.get(tabId);
    if (!entry) return null;
    this.touch(tabId, entry);
    return entry.value;
  }

  peek(tabId: string): EditorLruEntry<T> | null {
    return this.entries.get(tabId) ?? null;
  }

  set(tabId: string, value: T, rev: number): void {
    const existing = this.entries.get(tabId);
    if (existing) {
      existing.value = value;
      existing.rev = rev;
      this.touch(tabId, existing);
    } else {
      this.entries.set(tabId, { value, rev, dirty: false });
    }
    this.prune();
  }

  setDirty(tabId: string, dirty: boolean): void {
    const entry = this.entries.get(tabId);
    if (!entry) return;
    entry.dirty = dirty;
    if (!dirty) this.prune();
  }

  isDirty(tabId: string): boolean {
    return this.entries.get(tabId)?.dirty ?? false;
  }

  setActive(tabId: string | null): void {
    this.active = tabId;
  }

  drop(tabId: string): void {
    this.entries.delete(tabId);
    if (this.active === tabId) this.active = null;
  }

  clear(): void {
    this.entries.clear();
    this.active = null;
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  private touch(tabId: string, entry: EditorLruEntry<T>): void {
    this.entries.delete(tabId);
    this.entries.set(tabId, entry);
  }

  private prune(): void {
    let cleanCount = 0;
    for (const entry of this.entries.values()) {
      if (!entry.dirty) cleanCount++;
    }
    if (cleanCount <= this.limit) return;
    for (const [tabId, entry] of this.entries) {
      if (cleanCount <= this.limit) break;
      if (entry.dirty || tabId === this.active) continue;
      this.entries.delete(tabId);
      cleanCount--;
    }
  }
}
