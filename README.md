-- Active: 1791363800267@@127.0.0.1@3306@intellireturn_rma
# IntelliReturn — Enterprise AI-Powered RMA System

## Problem Statement
E-commerce and retail enterprises suffer significant revenue leakage, operational delays, and return fraud due to manual, fragmented Return Merchandise Authorization (RMA) workflows:
- **Slow Manual Triage:** Support teams manually inspect return reasons, damage photos, and policy eligibility, delaying customer resolutions.
- **Return & Item-Mismatch Fraud:** High-frequency returners, missing damage proof, and wrong-item/brick-in-box returns often slip through without automated cross-referencing or rolling account risk tracking.
- **Cash Refund Leakage:** Standard refund flows push 100% of value back to banks instead of retaining revenue via store credit incentives or instant variant exchanges.
- **Inventory & State Corruption:** Lack of strict lifecycle enforcement and concurrency controls leads to premature refunds or inaccurate sellable, refurbishment, and scrap inventory counts.

IntelliReturn solves this by automating end-to-end reverse logistics—combining a strict 9-state Finite State Machine, Multimodal AI + Policy RAG triage, role-isolated portals, and atomic warehouse inventory disposition.

---

## Tech Stack
- **Backend:** Java 21 (JDK 22 runtime), Spring Boot 3.4.3 (`spring-boot-starter-web`, `spring-boot-starter-jdbc`, `spring-boot-starter-security`, `spring-boot-starter-validation`), Maven Wrapper (`3.9.9`)
- **Database:** MySQL 8.0+ (`intellireturn_rma`) with Spring `JdbcTemplate`, ACID `@Transactional` boundaries, `SELECT ... FOR UPDATE` row locks, and optimistic locking (`version` column)
- **Authentication & Security:** Stateless Spring Security + HS256 JWT (`JwtService`), BouncyCastle `SCrypt` (`N=16384, r=8, p=1, dkLen=64`) password hashing, and email-domain RBAC (`@gmail.com`, `@support.intellireturn`, `@warehouse.intellireturn`)
- **AI & Policy RAG:** Google Gemini `gemini-2.5-flash` Multimodal Vision API (`java.net.http.HttpClient`) + Lexical Token-Scoring RAG over `return_policy.md` + deterministic offline rule fallback
- **Document & QR Generation:** OpenPDF (`2.0.3`) + Google ZXing (`3.5.3`) for scannable PDF return packing slips and **GST Tax Invoice PDFs**
- **Frontend:** HTML5, CSS3, Vanilla ES6+ JavaScript, and Chart.js (`4.4.7`) served directly from `src/main/resources/static/`
- **API Documentation & Testing:** SpringDoc OpenAPI / Swagger UI (`/api/docs`, `/api/openapi.json`) and JUnit 5

---

## Architecture Used
IntelliReturn follows a **layered, stateless enterprise web architecture** backed by a strict Finite State Machine:

```
+-------------------------------------------------------------------+
|                  Presentation Layer (Port 3000)                   |
|        Full-Width Storefront + 3 Role-Based Portals (SPA)         |
|  - Customer Portal: Shop, Cart, Wallet, Orders, Address Book, RMAs  |
|  - Support Agent Portal: Triage Queue, Catalog/Stock, Analytics   |
|  - Warehouse Ops Portal: Dock Scanner, AI Co-Pilot, Inspection    |
+---------------------------------+---------------------------------+
                                  | HTTPS / REST + Multipart + JWT
                                  v
+-------------------------------------------------------------------+
|               Security & API Layer (Spring Boot 3.4)              |
|  - JwtAuthFilter & SecurityConfig (Stateless RBAC Enforcement)    |
|  - SystemAndAuthController | ShopAndCustomerController            |
|  - AdminAndWarehouseController | GlobalExceptionHandler (HTTP 409)|
+---------------------------------+---------------------------------+
                                  |
         +------------------------+------------------------+
         v                        v                        v
+------------------+   +---------------------+   +------------------+
| RmaEngineService |   |   AiTriageService   |   |  PdfSlipService  |
| - 9-State FSM    |   | - Policy RAG        |   | - OpenPDF 2.0    |
| - Eligibility    |   | - Gemini 2.5 Flash  |   | - ZXing QR Code  |
| - Financials     |   | - Fraud Scoring     |   |                  |
| - ESG & Analytics|   | - Offline Fallback  |   |                  |
+--------+---------+   +---------------------+   +------------------+
         |
         v
+-------------------------------------------------------------------+
|             Persistence Layer (MySqlRmaRepository)                |
|  MySQL 8.0 (intellireturn_rma) + Local Evidence Storage (uploads) |
|  Tables: users, products, orders, order_items, rma_requests,      |
|          rma_audit_logs, product_reviews, user_addresses,         |
|          user_notifications                                       |
+-------------------------------------------------------------------+
```

### Core Architectural Flows
1. **Strict 9-State Lifecycle (FSM):** Transitions (`REQUESTED` -> `AI_AUTO_APPROVED` / `PENDING_REVIEW` / `APPROVED` / `REJECTED` -> `IN_TRANSIT` -> `RECEIVED` -> `INSPECTED` -> `RESOLVED`) are validated by `RmaEngineService.assertValidTransition()`, throwing HTTP `409 Conflict` (`InvalidStateTransitionException`) on illegal jumps.
2. **Hybrid AI & Explainable Fraud Pipeline:** Lexical RAG retrieves the top 3 matching policy clauses (`return_policy.md`), Gemini 2.5 Flash cross-references uploaded proof images against SKU/claim details, and a weighted risk engine evaluates 30-day velocity, ₹35,000 value caps, photo evidence, and rolling account risk.
3. **Atomic Concurrency Control:** Optimistic locking (`version` checks) on `products` and `rma_requests` prevents concurrent update collisions, while checkout, Store Credit Wallet adjustments, and warehouse stock bucket updates (`sellable_stock`, `refurb_stock`, `scrap_count`) execute inside `@Transactional` blocks.
4. **End-to-End E-Commerce & Operations:** Supports live order tracking (`PLACED` -> `SHIPPED` -> `OUT_FOR_DELIVERY` -> `DELIVERED`), downloadable GST Tax Invoice PDFs, persisted Address Book (`user_addresses`), real-time role-based Notification Bell (`user_notifications`), and an Admin Catalog & Inventory Manager.
