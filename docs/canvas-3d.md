# 3D on the Canvas: short guide

New in ChemEdit 1.10.0. The cube button is in the ChemEdit toolbar at the left of a Canvas.

## Make a 3D card

| Select | Press the cube button |
|---|---|
| a drawing made with ChemEdit, or a structure file | a 3D card appears beside it |
| a text card with a SMILES or a structure block | the same |
| a text card with a name, such as Aspirin | the same, if *Online lookup* is on |
| several cards | one 3D card for each |
| nothing | draw a structure, and it becomes a 3D card |

Right-click a card → *Show in 3D beside it* does the same. You can also drop an `.xyz`, `.cif`, `.pdb` or 3D `.mol` file on the
Canvas, or type a ```chem3d block or `![[file.xyz|3d]]` in a card.

The card you started from is never changed. A reaction cannot be shown in 3D: select one structure.

## Use it

- **Click the card once**, then **drag in the picture** to turn it.
- **Move** the card by its top bar, or drag it while it is not selected.
- The top bar shows when the card is selected: look, hydrogens, symbols, spin, best shape, larger, smaller, and the "…" menu.
- **Double-click** edits the structure. For a card that points to a file, it opens the file.
- "…" → **Keep this view in the card** saves the turn, zoom and look. Without it, the card opens in the standard view again.
- The wheel still moves and zooms the Canvas.

## Good to know

- A 3D card does not follow later changes of the drawing beside it. Double-click the 3D card, or make a new one.
- A card with other text around the block stays a normal note, with the picture as one part of it.
- Without ChemEdit the card shows its text, so nothing is lost.

## For developers

`CanvasBridge.ts` (the button and menu) and the shared files `universal/plugin/canvas3d.ts`, `universal/chem/card3d.ts` and `universal/plugin/view3d.ts`.
