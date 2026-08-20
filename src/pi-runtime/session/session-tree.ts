import type { LabelEntry, SessionEntry, SessionHeader } from "../protocol/entries.js";

export type SessionRecord = Exclude<SessionEntry, SessionHeader>;

export interface SessionTreeNode {
  entry: SessionRecord;
  children: SessionTreeNode[];
  label?: string;
  labelTimestamp?: string;
}

export class SessionTree {
  private readonly byId = new Map<string, SessionRecord>();
  private readonly entries: SessionRecord[];
  private readonly labels = new Map<string, { value: string; timestamp: string }>();
  private leafId: string | null;

  public constructor(entries: SessionRecord[] = [], leafId?: string | null) {
    this.entries = entries.slice();
    for (const entry of this.entries) {
      if (this.byId.has(entry.id)) {
        throw new Error(`Duplicate entry ID ${entry.id}`);
      }
      this.byId.set(entry.id, entry);
      if (entry.type === "label") this.applyLabel(entry);
    }
    for (const entry of this.entries) {
      if (entry.parentId !== null && !this.byId.has(entry.parentId)) {
        throw new Error(`Dangling parent ${entry.parentId} for entry ${entry.id}`);
      }
      this.assertAcyclic(entry);
    }
    this.leafId = leafId === undefined ? (this.entries.at(-1)?.id ?? null) : leafId;
    if (this.leafId !== null && !this.byId.has(this.leafId))
      throw new Error(`Unknown active leaf ${this.leafId}`);
  }

  public append(entry: SessionRecord): void {
    if (this.byId.has(entry.id)) throw new Error(`Entry ${entry.id} already exists`);
    if (entry.parentId !== null && !this.byId.has(entry.parentId)) {
      throw new Error(`Parent entry ${entry.parentId} not found`);
    }
    this.entries.push(entry);
    this.byId.set(entry.id, entry);
    if (entry.type === "label") this.applyLabel(entry);
    this.leafId = entry.id;
  }

  public getEntries(): SessionRecord[] {
    return this.entries.slice();
  }

  public getEntry(id: string): SessionRecord | undefined {
    return this.byId.get(id);
  }

  public getLeafId(): string | null {
    return this.leafId;
  }

  public getLeafEntry(): SessionRecord | undefined {
    return this.leafId === null ? undefined : this.byId.get(this.leafId);
  }

  public getLabel(id: string): string | undefined {
    return this.labels.get(id)?.value;
  }

  public getChildren(parentId: string): SessionRecord[] {
    return this.entries.filter((entry) => entry.parentId === parentId);
  }

  public getBranch(fromId?: string): SessionRecord[] {
    const branch: SessionRecord[] = [];
    let current = this.byId.get(fromId ?? this.leafId ?? "");
    const visited = new Set<string>();
    while (current) {
      if (visited.has(current.id))
        throw new Error(`Cycle detected at entry ${current.id}`);
      visited.add(current.id);
      branch.push(current);
      current = current.parentId === null ? undefined : this.byId.get(current.parentId);
    }
    branch.reverse();
    return branch;
  }

  public branch(entryId: string): void {
    if (!this.byId.has(entryId)) throw new Error(`Entry ${entryId} not found`);
    this.leafId = entryId;
  }

  public resetLeaf(): void {
    this.leafId = null;
  }

  public getTree(): SessionTreeNode[] {
    const nodes = new Map<string, SessionTreeNode>();
    const roots: SessionTreeNode[] = [];
    for (const entry of this.entries) {
      const label = this.labels.get(entry.id);
      nodes.set(entry.id, {
        entry,
        children: [],
        ...(label === undefined
          ? {}
          : { label: label.value, labelTimestamp: label.timestamp }),
      });
    }
    for (const entry of this.entries) {
      const node = nodes.get(entry.id);
      const parent = entry.parentId === null ? undefined : nodes.get(entry.parentId);
      if (node === undefined) continue;
      if (parent === undefined) roots.push(node);
      else parent.children.push(node);
    }
    return roots;
  }

  private applyLabel(entry: LabelEntry): void {
    if (entry.label === undefined || entry.label === "")
      this.labels.delete(entry.targetId);
    else
      this.labels.set(entry.targetId, {
        value: entry.label,
        timestamp: entry.timestamp,
      });
  }

  private assertAcyclic(start: SessionRecord): void {
    const visited = new Set<string>();
    let current: SessionRecord | undefined = start;
    while (current !== undefined) {
      if (visited.has(current.id))
        throw new Error(`Cycle detected at entry ${current.id}`);
      visited.add(current.id);
      current = current.parentId === null ? undefined : this.byId.get(current.parentId);
    }
  }
}
