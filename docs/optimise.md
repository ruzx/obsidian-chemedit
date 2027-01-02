# Optimisation: what to run next

A ```chem-calc block with `type: optimize` takes the experiments you have already done and suggests
the next ones. It does not need a plate: any table will do, and you can type it by hand.

Insert it with **Insert optimisation (suggest the next experiments)**, or from *Insert calculator…*.

```chem-calc
type: optimize
title: Amide coupling, yield against cost
objectives:
  - { name: yield, goal: max, unit: "%" }
  - { name: cost,  goal: min, unit: EUR/mmol, from: cost }
cost_aware: true
budget: 24
factors:
  - name: Coupling agent
    levels: [{ name: HATU, cost: 4.1 }, { name: T3P, cost: 1.2 }, { name: EDC/HOBt, cost: 0.8 }]
  - name: Base
    levels: [DIPEA, NMM, none]
  - name: Temperature
    unit: °C
    levels: [0, 25, 40]
exclude: ["Coupling agent=EDC/HOBt & Base=none"]
runs:
  - { f: { Coupling agent: HATU, Base: DIPEA, Temperature: "25" }, y: { yield: 78 } }
  - { f: { Coupling agent: T3P,  Base: DIPEA, Temperature: "25" }, y: { yield: 71 } }
suggest: 4
```

Everything can also be filled in by tapping: factors, levels, goals and the experiments themselves.

## The parts

| Line | What it means |
|---|---|
| `factors` | what you vary. A level may carry a price: `{ name: XPhos, cost: 4.8 }`, or in the boxes, `XPhos = 4.8`. A factor whose levels are all numbers (60, 80, 100) is treated as numeric, so the model can interpolate between them. |
| `objectives` | what counts as better. `goal: max` or `goal: min`. `from: cost` means the value is added up from the level costs, not measured. |
| `runs` | one line per experiment: the levels in `f`, the results in `y`. `skip: true` leaves one out without deleting it. |
| `exclude` | combinations that cannot be run: `Ligand=none & Base=Et3N`, or `Temperature!=120`. They are never suggested. |
| `budget` | how many experiments you can afford in total. Used to tell you when screening everything is simpler. |
| `cost_aware` | divides the expected gain by the cost, so a cheap experiment wins a tie. |
| `suggest` | how many to suggest at a time. |

## How the suggestions are made

A Gaussian process is fitted to your results (the same model the HTE plate uses, now shared).
A categorical factor matches or it does not; a numeric factor is smooth. The next experiment is the
one with the largest **expected improvement**: partly the highest predicted value, partly the largest
uncertainty, so it does not only dig where it already knows.

For a batch, the first pick is made, the model is told to believe its own prediction, and the next is
picked — so the batch does not contain four versions of the same idea.

**With several goals** there is no single best. Each suggestion in the batch is the best compromise for
one random weighting of the goals (the ParEGO method), so four suggestions cover the trade-off instead of
one corner of it. The **trade-off front** below lists the experiments that nothing else beats on every goal.

## What it tells you about itself

- **±x, leave-one-out.** Each of your results is left out in turn and predicted from the rest. That is
  the error bar you should believe, not the one the model reports about itself.
- **What mattered.** Each factor is removed and the model is refitted. How much worse it gets is that
  factor's share. A factor that changes nothing gets "no effect that the model can see".
- **Would picking at random have done as well?** Starting from your first four results, the rule is
  replayed over the experiments you already ran, and compared with 200 random orders of the same
  experiments. If random did as well, it says so. Published work on Bayesian optimisation rarely makes
  this comparison; it is worth making on your own data.
- **When to stop**, and when not to start: if every allowed combination fits in your budget, it says to
  screen them all instead.

## Limits

- The model works well up to roughly 10–20 factors. Beyond that, narrow the space down first.
- Spaces above 20,000 combinations are cut off, and it says so.
- Fewer than three results: the suggestions are spread over the levels, not modelled.
- It assumes your measurements are comparable. One repeat of your best condition tells the model how
  noisy the assay is, and makes every later suggestion better calibrated. The block asks for one.

## Getting the table out

The copy button gives a CSV with one column per factor plus one-hot columns, ready for Excel or for
training your own model.
