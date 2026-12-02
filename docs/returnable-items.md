# Returnable Items Tracking

## Data model

Migration `0049_create_returnable_items_module.sql` adds configurable schemes, immutable published versions, product-ID rules, vendor/scheme balance rows, source-event idempotency, an append-only ledger, FIFO liability applications, and reconciliation batches/items. Quantities use `DECIMAL(18,6)` and service arithmetic uses integer micro-units; ratios are positive integers and a rule is `obligation_numerator / product_quantity_denominator`.

Scheme edits publish a new version while retiring the prior version at the effective boundary. Existing ledger rows retain the version and ratio used. Scheme deactivation stops new live obligations but keeps existing balances visible and allows return capture/corrections so outstanding balances are not stranded; it does not delete history.

## Operational processing

`visit_logs.stock_added` is the delivered-quantity source for both standard Visits and Supply entries. `visitService.ts` and `supplyService.ts` call `recordVisitObligations()` on the same transaction connection after inserting the VisitLog. Active rules are matched by product ID and the source timestamp. `adminStockService.ts` appends a compensating event in the same transaction when a Visit is reversed. Source-event unique keys and ledger idempotency keys prevent duplicate posting.

Delivery Request completion remains the return-capture entry point. `deliveryService.ts` records submitted scheme quantities through `recordDeliveryRequestReceipts()` inside the completion transaction, after the repository locks and validates the Delivery Request and before it marks it delivered. The authenticated session user is used as actor. The one-time `returnable_legacy_scheme_config` selection identifies the single whole-number scheme mirrored to `delivery_empty_gallon_returns`; its generic ledger write, legacy mirror, and global attribution claim share the completion transaction. Other schemes are not written to the legacy table. Completion without a generic receipt payload (including the legacy supervisor path) preserves the existing legacy write behavior. The unique legacy delivery constraint and global return claim prevent duplicate mirrors and cross-scheme reassignment.

For a receipt, `applied = min(current balance, actual received)`, `excess = actual - applied`, and the new balance is old balance minus applied. Excess is kept in the ledger but is not a credit. Positive obligations and adjustments create FIFO liabilities; debits are tied to the liabilities they consume in `returnable_ledger_applications`.

## Corrections and audit

Opening balances, signed administrative adjustments, and linked corrections are appended ledger entries with reason, actor, timestamp, before/after balance, and optional related transaction. Negative adjustments cannot make an account negative. No posted transaction is edited or deleted by the application.

## Permissions and interfaces

`returnables.balances.view` and `returnables.returns.record` are granted to delivery staff. Delivery staff can search the positive-balance list and record returns only through Delivery Request completion; scheme responses omit product-rule details. `returnables.history.view`, `returnables.adjustments.manage`, `returnables.schemes.manage`, and `returnables.reconciliation.manage` remain within Admin/Super Admin role ceilings. Route handlers and server pages enforce the same permissions; UI hiding is supplementary.

Administrators manage schemes at `/returnables/schemes`, inspect all active-scheme accounts at `/returnables`, and view account history/adjustments at `/returnables/accounts/[vendorId]/[schemeId]`. Reconciliation is preview-first at `/returnables/reconciliation`.

## Historical reconciliation

Reconciliation previews use historical `visit_logs.stock_added` rows and, only when explicitly selected, legacy `delivery_empty_gallon_returns` rows whose Delivery Request has a direct vendor ID and delivered status. No vendor name/date matching is performed. Reversed visits, missing references, unconfigured product eligibility, and unconfirmed legacy data are flagged and excluded. `returnable_legacy_return_attributions.return_id` is a global primary key: a source return can be posted to one scheme only, whether it is claimed live or by one approved historical batch, and an assigned source is shown as an exception in later previews. An administrator reviews the saved source fingerprint and reason; approval takes the exclusive source gate, locks affected vendor/scheme accounts before source and ledger rows, rechecks the source set, requires acknowledgement for exceptions, and appends historical ledger rows plus the legacy attribution claims in one transaction. Approval persists a per-scheme cutoff record containing the source fingerprint, source count, batch, approver and timestamp. The exact approved reconciliation item set—not timestamp comparison—is the historical/live boundary. Every Visit/Supply writer takes the shared source gate through commit and checks whether its Visit ID is in that approved set. Approval takes the exclusive gate through commit, so a source commit is either included in the frozen set or occurs after it. Timestamp equality within a second has no effect on ownership. Schemes may be configured before launch but are not exposed to delivery users or live accounting until atomic reconciliation approval establishes that cutover. Accounts with existing ledger history are not overwritten. Manual opening balances remain available for information that cannot be reconstructed.

## Migration and rollback

Apply migration `0049` and then follow-up migration `0050_returnable_cutovers_and_legacy_integrity.sql` after the existing sequence (including `0048`). Migration 0050 creates prerequisite unique indexes in separate ALTER statements before adding composite foreign keys; MySQL 8.0 validates self-referenced indexes when each constraint is created. The migrations add module tables and constraints without altering source records. No business database migration has been applied by this implementation task. Migration 0050 adds composite scheme/version constraints, global live/historical legacy-return claims, and the source gate/cutover and compatibility configuration tables. Rollback should be treated as a controlled data-preservation operation: do not drop ledger tables after they contain transactions; deactivate the module and retain the tables unless a separately approved export and archival plan exists. No cutover is activated automatically; approval in the module is the explicit operational cutover. Keep the legacy dashboard calculation available until a separately approved cutover verifies reconciliation and prevents double counting.

Ledger immutability is enforced by the accounting service boundary: there are no `UPDATE` or `DELETE` statements against posted ledger rows, and corrections insert linked transactions at creation time. The migration does not add triggers because the application uses a shared MySQL service identity for ordinary writes and migration execution; stronger protection requires a separately designed restricted database role. Source changes to `visit_logs.stock_added` are rejected by `VisitRepository.update()` until a same-transaction correction workflow is introduced.

## Operational risks

The repository does not preserve historical product eligibility/configuration. An administrator-selected version is therefore a reviewed reconciliation assumption, not proof of historical eligibility. MySQL and application integration behavior must be validated against the exact target database version and a disposable development schema before any deployment or migration.
