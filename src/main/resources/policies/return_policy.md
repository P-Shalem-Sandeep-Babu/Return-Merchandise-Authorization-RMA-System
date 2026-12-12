# IntelliReturn Enterprise Return & Reverse Logistics Policy

## Policy §1.1 — Standard Return Eligibility Window
- Standard hardware, peripherals, and accessories qualify for return within **30 calendar days** from `delivered_date`.
- Specialized or opened electronics without manufacturer defect must be returned within **15–30 days** depending on SKU `return_window_days`.
- Items outside their `return_window_days` window are ineligible unless an executive exception is granted by Support Operations.

## Policy §2.1 — Transit Damage Fast-Track (`DAMAGED_IN_TRANSIT`)
- Claims citing `DAMAGED_IN_TRANSIT` **require photographic proof** of the physical damage or crushed shipping carton.
- When multimodal vision confirms structural damage (`visionConfidenceScore >= 80%`), `fraudRiskScore < 55`, and gross order item value is `<= ₹35,000`, the claim qualifies for **AI_AUTO_APPROVED** with a **₹0 restocking fee** and prepaid return shipping.

## Policy §2.4 — High-Value Human Escalation
- Any return claim with gross value **exceeding ₹35,000** MUST be routed to `PENDING_REVIEW` for Support Agent human-in-the-loop verification before refund release, regardless of vision confidence.

## Policy §3.1 — Buyer Remorse & Open-Box Restocking Fee (`CHANGED_MIND`)
- Opened non-defective items returned under `CHANGED_MIND` or preference mismatch within the return window incur a standard **15% restocking fee** (`APPROVE_WITH_FEE`).
- Restocking fees may be waived by a Support Agent if catalog specifications were ambiguous (`NOT_AS_DESCRIBED`).

## Policy §3.3 — Defective Hardware Warranty (`DEFECTIVE`)
- Hardware defects reported within the return window qualify for **100% refund or replacement** with **₹0 restocking fee**.
- Returned electronics must undergo **serial number verification** at Warehouse Dock Receiving Gate 4B prior to final disposition (`RESTOCK_SELLABLE`, `MOVE_TO_REFURB`, or `SCRAP_WRITE_OFF`).

## Policy §4.2 — Hygiene & Personal Care Final Sale
- Sealed personal care, hygiene, and ear-tip SKUs (`is_returnable = false`) are **strictly non-returnable** once delivered/opened for health and safety compliance.

## Policy §5.1 — Fraud Velocity & Wrong-Item Guardrails
- Accounts with **more than 3 returns in the last 30 days** or a rolling **`fraud_risk_score > 70`** require **mandatory human escalation (`PENDING_REVIEW`)** and cannot be auto-approved.
- Any entity mismatch between uploaded proof photography and the ordered SKU/manifest weight triggers a high-risk fraud alert (`fraudRiskScore >= 70`) and Support Agent audit.
