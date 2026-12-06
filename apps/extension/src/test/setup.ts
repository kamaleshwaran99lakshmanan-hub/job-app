import { afterEach, vi } from 'vitest';

/** jsdom has no DataTransfer; this is the small part of it the resume attachment uses. */
class FakeDataTransfer {
  private readonly list: File[] = [];
  readonly items = { add: (file: File) => void this.list.push(file) };
  get files(): FileList {
    const files = [...this.list] as unknown as FileList & { item(i: number): File | null };
    Object.defineProperty(files, 'item', { value: (i: number) => this.list[i] ?? null });
    return files;
  }
}
vi.stubGlobal('DataTransfer', FakeDataTransfer);

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});
