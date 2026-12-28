// Keeps the text of a locked experiment from being typed over in the editor.
import { EditorState, Extension } from "@codemirror/state";
import { Notice } from "obsidian";
import { allowed, openRanges } from "../chem/elnlock";

let last = 0;
export function lockedNotice() {
  if (Date.now() - last < 3000) return;
  last = Date.now();
  new Notice("This experiment is locked. Analytical data and the conclusion stay open. To change the rest, click Unlock in the experiment table.");
}

/** Only typing, pasting, deleting and dragging are checked: undo, Obsidian Sync and the plugin's own writes must always get through. */
export function elnGuard(): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
    const open = openRanges(tr.startState.doc.toString());
    if (!open) return tr;
    let ok = true;
    tr.changes.iterChanges((from, to) => { if (!allowed(open, from, to)) ok = false; });
    if (ok) return tr;
    lockedNotice();
    return [];
  });
}
