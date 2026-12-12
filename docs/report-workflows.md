# Comparing inventory reports

Open **Compare reports** in a new chat, or open **Playbooks → Report workflows**. Comparison runs locally without a provider key, store login or browser extension. Monaw reads exports that you supply. It never updates the shop or warehouse.

## Try the two-day sample

1. Keep **Two-day sample** and **Day 1** selected. Click **Compare reports**. Five product and location pairs produce one stockout, three questions and one match.
2. Expand **PEN-04**. Row 4 in the shop shows eight available for sale. Row 4 in the warehouse shows zero.
3. Expand **TEA-06**, enter `6` and check the conversion of two cases to twelve individual units. **Apply once** expires with this batch. **Remember rule** adds the conversion to the configuration being tested. Use **Undo rule** to remove it.
4. Review the leading-zero candidate `0017` and `17`. Confirm it only if both codes refer to the same product. Confirm the two warehouse rows for **CUP-01** only if they are separate lots. Otherwise leave them for review.
5. Choose **Save as workflow**, inspect the steps, then save version 1. **Run day 2** shows **PEN-04** recovered and **LIN-02** newly out of stock. A remembered conversion now compares three cases with eighteen units. Download either result as CSV.

The sample dates are December 10 and 11, 2026. Sample files are generated in memory. You can save a sample workflow for practice. Scheduling requires local files.

For a local practice run with four fictional files, use the [two-day exercise and answer key](pilots/monaw-v1.3/README.md) in Chinese.

## Prepare your own exports

Use **Local files** and select an existing workspace. Both input files and the output directory must be inside it. Use **Browse** for a single file or enter a relative path such as `exports/shop-{date}.csv` and `exports/warehouse-{date}.xlsx`. A fixed filename is also supported. The business date replaces every `{date}` with `YYYY-MM-DD`. Wildcards, links, path traversal and automatically choosing the latest file are unsupported.

The first row must contain headers. For example, a shop export could contain the following rows.

```csv
SKU,Location,Quantity,Unit,Date,Supplier
0017,WH1,6,each,2026-12-10,North
TEA-06,WH1,12,each,2026-12-10,North
```

| Field | How to prepare it |
| --- | --- |
| SKU and Location | Use text identifiers without surrounding whitespace. Match both columns exactly. Excel identifiers with simple zero padding are supported. Preserve long identifiers as text before export. |
| Quantity | Map each file's **sellable** inventory column. Use whole, nonnegative amounts. Blank, negative or fractional quantities require review. Zero is a real quantity. |
| Unit | Use consistent labels. For different units, enter the number of shop units per warehouse unit. |
| Date | Use the same ISO date in every row, or an Excel date cell. A stale or missing date stops the batch. |
| Supplier | Map this optional column explicitly under **Column mapping**, or enter a fixed supplier. Do this whenever the supplier matters for packaging. An unreported supplier change cannot be detected. |

Each UTF-8 comma-separated CSV or XLSX is limited to 10 MB and 10,000 data rows. XLSX requires an exact worksheet name, exported values without formulas or errors, and an expanded workbook under 50 MB. Only mapped columns are used for comparison.

**Compare and save CSV** authorizes creation of a result file for this run. The output folder must already exist. A period means the workspace root. The app never overwrites an existing result. It reopens the CSV and checks the bytes against the calculated export. **Verified CSV** describes that check. A verified export can still contain stockouts and unresolved questions. When output verification fails, inspect the file and rerun after correcting the problem. Keep original inputs intact.

## Review or undo an export on Windows

**Open export chat** shows the comparison summary and file change. Exports for a workflow normally share a chat in the same workspace. The chat records the path, counts and verification details. The full rows remain in local report history and the CSV.

1. On the result page or in **History**, select the business date you want to undo. Check the filename, especially when several batches share a chat.
2. Choose **Undo** and inspect the affected file. **Cancel** keeps the file. Confirm **Undo** to remove only that generated CSV. If the file has changed, permissions have changed, or the original evidence is unavailable, Monaw stops the operation.
3. **Download CSV** can still retrieve the verified result while it remains in history. Undo leaves source files, saved rules and the historical baseline intact. Running the identical batch again will report the previous Undo. It will not recreate the removed file.

Deleting the export chat removes its Undo records. The verified comparison stays in report history until you delete it or it expires. Sample downloads, exports made before file tracking, and unattended exports do not offer desktop Undo.

A failed verification never advances the baseline. If an output was written before verification failed, check the export chat and folder before retrying. Monaw will not take ownership of a file already at that path.

## Reuse a workflow

- **Change inputs** lets you change the date, sources, worksheets, column mapping or output path. Test edits and save a new version. Existing schedules continue using the version they reference until edited explicitly.
- A conversion, SKU match or lot decision is scoped to this workflow, workspace, source pair, product codes, location, supplier information and units. New inputs with changed identifiers require confirmation. Temporary decisions must be removed by retesting before saving a version.
- **History** opens the last 50 verified batches for the selected workflow. The comparison uses the latest earlier verified date with the same sources, mappings and rules. Recovered means a previous stockout was resolved by known quantities. Missing or undecided rows never establish recovery. The first verified batch treats stockouts as new.
- Trial results contain the mapped source values, row numbers and output paths in the local database. Runtime retention removes results after 30 days. **Settings → Activity log → Delete Data** clears report history. Saved definitions and exported files remain. Deleting a workflow from **Report workflows** removes its versions and results. Schedules that reference it will stop with an error.

## Schedule a version

Verify the same file configuration on two distinct business dates. Select **Schedule** next to the result or **Saved workflow** in the task editor. Choose the verified version, timezone and schedule. Set the number of days before the scheduled date to zero for same-day exports or one for yesterday's reports. Check both expected filenames.

The scheduler captures the business date, version and parameters when it accepts a run. Unattended runs must be able to read both sources and write the output within the Monaw workspace without interactive approval. The default policy asks for write confirmation. If that approval is required, run the comparison manually. An unavailable version, missing file, changed workspace or revoked permission stops execution. There is no model fallback.

Open a task's run history and choose **Review inputs and rerun** to inspect the expected files and retry with current permissions. Telegram delivery is optional. Workflow notifications cover new stockouts and blockers, including records requiring review. Retrying delivery uses the original notification and never runs the comparison again. See [Scheduling](scheduling.md) for overlap policies and delivery recovery.
