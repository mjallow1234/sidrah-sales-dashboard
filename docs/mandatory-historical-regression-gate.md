# Mandatory historical compatibility gate

Before a release that changes financial, inventory, visit, or vendor reporting code, run database-backed isolated fixtures for each of these operational workflows:

1. Record Visit, including restock-only, cash-only, combined, excess payment, and historical-debt-first recovery.
2. Cash collection by an administrator and an authorized sales representative.
3. Supply Stock and multi-product restocking.
4. Vendor Details and Product Summary, including historical, tracked, mixed, settled, credited, and unresolved products.
5. Admin Stock transfers, retrievals, and safe reversals.
6. Vendor Adjustments preview, confirmation, history, and reversal.
7. Cash accountability and its effect on product eligibility.

Fixtures must cover known historical prices, missing prices, free stock, opening inventory, transfers, retrievals, reversed movements, unallocated payments, reconciliation adjustments, and both inactive and active financial-feature states. Assertions must verify persisted database outcomes, not only API responses or rendered labels.

The release gate must record passed, failed, and skipped scenarios with the reason for every skip. A high count of unrelated unit tests does not replace this gate.
