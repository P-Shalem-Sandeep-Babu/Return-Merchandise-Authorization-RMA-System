package com.intellireturn.rma.repository;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellireturn.rma.domain.RmaEnums.*;
import com.intellireturn.rma.domain.RmaExceptions.ApiException;
import com.intellireturn.rma.domain.RmaExceptions.OptimisticLockException;
import com.intellireturn.rma.domain.RmaModels.*;
import com.intellireturn.rma.service.PasswordHashService;
import com.intellireturn.rma.service.RmaEngineService;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
public class MySqlRmaRepository {
  private static final Map<UserRole, String[]> ROLE_META = Map.of(
      UserRole.CUSTOMER, new String[] { "Customer", "Customer Portal (Orders & Returns)" },
      UserRole.SUPPORT_AGENT, new String[] { "Support Agent", "Support Operations (Triage Queue & Analytics)" },
      UserRole.ADMIN, new String[] { "Admin", "Admin Operations (Triage Queue & Analytics)" },
      UserRole.WAREHOUSE_OPS, new String[] { "Warehouse Ops", "Warehouse Ops (Gate 4B Dock Receiving)" }
  );

  private final JdbcTemplate jdbc;
  private final ObjectMapper mapper;
  private final RmaEngineService engine;
  private final PasswordHashService passwordHashService;
  private final Path uploadsDir;
  private final boolean autoDdl;

  public MySqlRmaRepository(
      JdbcTemplate jdbc,
      ObjectMapper mapper,
      RmaEngineService engine,
      PasswordHashService passwordHashService,
      @Value("${intellireturn.uploads-dir:./uploads}") String uploadsDir,
      @Value("${intellireturn.auto-ddl:true}") boolean autoDdl
  ) {
    this.jdbc = jdbc;
    this.mapper = mapper;
    this.engine = engine;
    this.passwordHashService = passwordHashService;
    this.uploadsDir = Path.of(uploadsDir).toAbsolutePath().normalize();
    this.autoDdl = autoDdl;
  }

  public boolean isDatabaseHealthy() {
    try {
      Integer res = jdbc.queryForObject("SELECT 1", Integer.class);
      return res != null && res == 1;
    } catch (Exception ex) {
      return false;
    }
  }

  @PostConstruct
  public void ensureSchemaCompatibility() {
    if (!autoDdl) return;
    ensureColumn("users", "store_credit_balance",
        "ALTER TABLE `users` ADD COLUMN `store_credit_balance` DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER `fraud_risk_score`");
    ensureColumn("rma_requests", "fraud_signals",
        "ALTER TABLE `rma_requests` ADD COLUMN `fraud_signals` JSON NULL AFTER `fraud_risk_score`");
    ensureColumn("rma_requests", "store_credit_credited",
        "ALTER TABLE `rma_requests` ADD COLUMN `store_credit_credited` TINYINT(1) NOT NULL DEFAULT 0 AFTER `fraud_signals`");
    ensureColumn("orders", "payment_method",
        "ALTER TABLE `orders` ADD COLUMN `payment_method` VARCHAR(60) NULL AFTER `status`");
    ensureColumn("orders", "emi_plan",
        "ALTER TABLE `orders` ADD COLUMN `emi_plan` VARCHAR(160) NULL AFTER `payment_method`");
    ensureColumn("orders", "delivery_address",
        "ALTER TABLE `orders` ADD COLUMN `delivery_address` VARCHAR(350) NULL AFTER `emi_plan`");
    ensureColumn("orders", "store_credit_applied",
        "ALTER TABLE `orders` ADD COLUMN `store_credit_applied` DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER `delivery_address`");
    ensureColumn("orders", "net_payable",
        "ALTER TABLE `orders` ADD COLUMN `net_payable` DECIMAL(12, 2) NULL AFTER `store_credit_applied`");
    ensureColumn("orders", "promo_code",
        "ALTER TABLE `orders` ADD COLUMN `promo_code` VARCHAR(40) NULL AFTER `net_payable`");
    ensureColumn("orders", "promo_discount",
        "ALTER TABLE `orders` ADD COLUMN `promo_discount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00 AFTER `promo_code`");
    ensureColumn("orders", "tracking_number",
        "ALTER TABLE `orders` ADD COLUMN `tracking_number` VARCHAR(64) NULL AFTER `status`");
    ensureOrdersStatusEnum();
    ensureReviewsTable();
    ensureAddressesTable();
    ensureNotificationsTable();
    seedDefaultPersonasIfEmpty();
    syncExpandedLifestyleCatalog();
  }

  private void ensureNotificationsTable() {
    try {
      jdbc.execute(
          """
          CREATE TABLE IF NOT EXISTS `user_notifications` (
            `id` VARCHAR(64) NOT NULL PRIMARY KEY,
            `user_id` VARCHAR(64) NOT NULL,
            `title` VARCHAR(160) NOT NULL,
            `message` VARCHAR(400) NOT NULL,
            `category` VARCHAR(40) NOT NULL DEFAULT 'INFO',
            `target_tab` VARCHAR(40) NULL,
            `is_read` TINYINT(1) NOT NULL DEFAULT 0,
            `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX `idx_user_notif_user_id` (`user_id`)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          """
      );
      Integer cnt = jdbc.queryForObject("SELECT COUNT(*) FROM user_notifications", Integer.class);
      if (cnt != null && cnt == 0) {
        jdbc.update(
            "INSERT INTO user_notifications (id, user_id, title, message, category, target_tab, is_read) VALUES (?, ?, ?, ?, ?, ?, 0)",
            "notif-rahul-1", "usr-rahul", "Welcome to IntelliReturn",
            "Your Store Credit Wallet and 1-Click Variant Exchange are active on all eligible orders.",
            "SUCCESS", "wallet"
        );
        jdbc.update(
            "INSERT INTO user_notifications (id, user_id, title, message, category, target_tab, is_read) VALUES (?, ?, ?, ?, ?, ?, 0)",
            "notif-priya-1", "usr-priya", "2 High-Risk Claims Pending",
            "Gemini 2.5 Flash flagged high-risk claims in the Support Operations triage queue.",
            "WARN", "queue"
        );
      }
    } catch (Exception ignored) {
      // Ignore in non-MySQL test contexts
    }
  }

  private void ensureOrdersStatusEnum() {
    try {
      jdbc.execute(
          "ALTER TABLE `orders` MODIFY COLUMN `status` ENUM('PLACED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'PARTIALLY_RETURNED', 'RETURNED') NOT NULL DEFAULT 'DELIVERED'"
      );
    } catch (Exception ignored) {
      // Ignore in non-MySQL test contexts
    }
  }

  private void ensureAddressesTable() {
    try {
      jdbc.execute(
          """
          CREATE TABLE IF NOT EXISTS `user_addresses` (
            `id` VARCHAR(64) NOT NULL PRIMARY KEY,
            `user_id` VARCHAR(64) NOT NULL,
            `label` VARCHAR(60) NOT NULL,
            `recipient_name` VARCHAR(120) NOT NULL,
            `phone` VARCHAR(30) NOT NULL,
            `address_line` VARCHAR(300) NOT NULL,
            `city` VARCHAR(80) NOT NULL,
            `state_name` VARCHAR(80) NOT NULL,
            `pincode` VARCHAR(16) NOT NULL,
            `is_default` TINYINT(1) NOT NULL DEFAULT 0,
            `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX `idx_user_addresses_user_id` (`user_id`)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          """
      );
      Integer cnt = jdbc.queryForObject("SELECT COUNT(*) FROM user_addresses WHERE user_id = 'usr-rahul'", Integer.class);
      if (cnt != null && cnt == 0) {
        jdbc.update(
            "INSERT INTO user_addresses (id, user_id, label, recipient_name, phone, address_line, city, state_name, pincode, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
            "addr-rahul-home", "usr-rahul", "Home", "Rahul Sharma", "+91 98450 11223",
            "Flat 208, Whitefield Main Rd, Prestige Shantiniketan", "Bengaluru", "Karnataka", "560066"
        );
        jdbc.update(
            "INSERT INTO user_addresses (id, user_id, label, recipient_name, phone, address_line, city, state_name, pincode, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
            "addr-rahul-work", "usr-rahul", "Office", "Rahul Sharma", "+91 98450 11223",
            "Tower B, 5th Floor, Ecospace Business Park, Bellandur", "Bengaluru", "Karnataka", "560103"
        );
      }
    } catch (Exception ignored) {
      // Ignore in non-MySQL test contexts
    }
  }

  private void ensureReviewsTable() {
    try {
      jdbc.execute(
          """
          CREATE TABLE IF NOT EXISTS `product_reviews` (
            `id` VARCHAR(64) NOT NULL PRIMARY KEY,
            `product_id` VARCHAR(64) NOT NULL,
            `customer_id` VARCHAR(64) NOT NULL,
            `customer_name` VARCHAR(120) NOT NULL,
            `rating` INT NOT NULL,
            `title` VARCHAR(180) NOT NULL,
            `comment` TEXT NOT NULL,
            `verified_purchase` TINYINT(1) NOT NULL DEFAULT 0,
            `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX `idx_reviews_product_id` (`product_id`)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          """
      );
      Integer cnt = jdbc.queryForObject("SELECT COUNT(*) FROM product_reviews", Integer.class);
      if (cnt != null && cnt == 0) {
        jdbc.update(
            "INSERT INTO product_reviews (id, product_id, customer_id, customer_name, rating, title, comment, verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            "rev-1", "prod-zfold8-ultra", "usr-rahul", "Rahul Sharma", 5,
            "Zero crease & insane 200MP camera",
            "Upgraded from Fold6. Cover screen feels like a regular flagship and multi-window productivity is unmatched."
        );
        jdbc.update(
            "INSERT INTO product_reviews (id, product_id, customer_id, customer_name, rating, title, comment, verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            "rev-2", "prod-iphone-16", "usr-rahul", "Rahul Sharma", 5,
            "Battery easily lasts all day",
            "Swapped Black for Ultramarine using 1-click Variant Exchange—super smooth delivery and camera control button is great."
        );
        jdbc.update(
            "INSERT INTO product_reviews (id, product_id, customer_id, customer_name, rating, title, comment, verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            "rev-3", "prod-lg-wm9", "usr-rahul", "Rahul Sharma", 5,
            "Whisper quiet even at 1400 RPM",
            "Steam+ cycle gets stains out effortlessly. Delivery team installed it the very next day."
        );
        jdbc.update(
            "INSERT INTO product_reviews (id, product_id, customer_id, customer_name, rating, title, comment, verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            "rev-4", "prod-zra-drs01", "usr-rahul", "Rahul Sharma", 4,
            "Gorgeous silk drape, true to size",
            "Color looks even richer in person. Love that size exchange is instant if needed."
        );
      }
    } catch (Exception ignored) {
      // Ignore in non-MySQL test contexts
    }
  }

  private void syncExpandedLifestyleCatalog() {
    try {
      List<ShopProduct> extras = List.of(
          buildCatalogProduct(
              "prod-lg-wm9", "SKU-LG-WM9", "LG 9kg AI Direct Drive Front Load Washing Machine", "LG", "Appliances",
              38990, 49990, 14, 30, true, "/images/prod_washing_machine.jpg",
              "AI Direct Drive front-load washer with Steam+ allergen removal, 1400 RPM spin, and smart ThinQ diagnostics.",
              List.of(spec("Capacity", "9 kg"), spec("Motor", "AI Direct Drive 1400 RPM"), spec("Hygiene", "Steam+ 99.9% Allergen Removal"), spec("Energy", "5-Star BEE Inverter")),
              List.of(
                  variant("var-lg-wm9-blk", "Middle Black", "9 kg", "#1E293B", 38990, 49990, 8, "/images/prod_washing_machine.jpg"),
                  variant("var-lg-wm9-slv", "Platinum Silver", "8 kg", "#94A3B8", 34990, 44990, 6, "/images/prod_washing_machine.jpg")
              )
          ),
          buildCatalogProduct(
              "prod-ffx-mtb29", "SKU-FFX-MTB29", "Firefox Tremor 29\" MTB Mountain Cycle (21-Speed)", "Firefox", "Sports & Cycles",
              22499, 28990, 16, 15, true, "/images/prod_mountain_cycle.jpg",
              "Lightweight 6061 alloy hardtail mountain cycle with Shimano Tourney 21-speed drivetrain and dual disc brakes.",
              List.of(spec("Frame", "6061 Alloy Hardtail"), spec("Gears", "Shimano 21-Speed"), spec("Brakes", "Dual Mechanical Disc"), spec("Suspension", "100mm Lockout Fork")),
              List.of(
                  variant("var-ffx-blk", "Matte Cyan Black", "29\" Wheel", "#0F172A", 22499, 28990, 9, "/images/prod_mountain_cycle.jpg"),
                  variant("var-ffx-red", "Crimson Red", "27.5\" Wheel", "#DC2626", 20999, 26990, 7, "/images/prod_mountain_cycle.jpg")
              )
          ),
          buildCatalogProduct(
              "prod-zra-drs01", "SKU-ZRA-DRS01", "Zara Emerald Floral Silk Midi Dress", "Zara", "Fashion & Dresses",
              4490, 5990, 36, 15, true, "/images/prod_floral_dress.jpg",
              "Breathable mulberry silk-blend floral midi dress with V-neckline, flutter sleeves, and instant size-swap support.",
              List.of(spec("Fabric", "100% Mulberry Silk Blend"), spec("Silhouette", "A-Line Midi · Flutter Sleeve"), spec("Care", "Gentle Cold Wash"), spec("Exchange", "1-Click Size Swap")),
              List.of(
                  variant("var-zra-m", "Emerald Teal", "Size M", "#0D9488", 4490, 5990, 14, "/images/prod_floral_dress.jpg"),
                  variant("var-zra-s", "Emerald Teal", "Size S", "#14B8A6", 4490, 5990, 10, "/images/prod_floral_dress.jpg"),
                  variant("var-zra-l", "Emerald Teal", "Size L", "#115E59", 4490, 5990, 12, "/images/prod_floral_dress.jpg")
              )
          ),
          buildCatalogProduct(
              "prod-nke-peg41", "SKU-NKE-PEG41", "Nike Air Zoom Pegasus 41 Running Shoes", "Nike", "Fashion & Dresses",
              11495, 13995, 28, 15, true, "/images/prod_running_shoes.jpg",
              "Dual Air Zoom units with ReactX foam midsole for responsive daily road running and effortless UK size exchanges.",
              List.of(spec("Cushioning", "Dual Air Zoom + ReactX"), spec("Upper", "Engineered Breathable Mesh"), spec("Weight", "297g (UK 9)"), spec("Exchange", "Free Size Exchange")),
              List.of(
                  variant("var-nke-uk9", "Volt Black", "UK 9", "#111827", 11495, 13995, 11, "/images/prod_running_shoes.jpg"),
                  variant("var-nke-uk10", "Volt Black", "UK 10", "#374151", 11495, 13995, 9, "/images/prod_running_shoes.jpg"),
                  variant("var-nke-uk8", "Volt Black", "UK 8", "#4B5563", 11495, 13995, 8, "/images/prod_running_shoes.jpg")
              )
          ),
          buildCatalogProduct(
              "prod-dys-tp07", "SKU-DYS-TP07", "Dyson Purifier Cool TP07 HEPA Air Purifier", "Dyson", "Appliances",
              44900, 52900, 11, 30, true, "/images/prod_air_purifier.jpg",
              "Fully sealed HEPA H13 + activated carbon filtration capturing 99.95% of ultrafine allergens across 600 sq ft.",
              List.of(spec("Filtration", "HEPA H13 + Carbon"), spec("Coverage", "600 sq ft"), spec("Airflow", "290 L/sec Air Multiplier"), spec("Control", "MyDyson App + Voice")),
              List.of(
                  variant("var-dys-wht", "White / Silver", "Tower", "#E2E8F0", 44900, 52900, 6, "/images/prod_air_purifier.jpg"),
                  variant("var-dys-nkl", "Nickel / Blue", "Tower", "#475569", 46900, 54900, 5, "/images/prod_air_purifier.jpg")
              )
          ),
          buildCatalogProduct(
              "prod-apl-aw10", "SKU-APL-AW10", "Apple Watch Series 10 GPS + Cellular (46mm)", "Apple", "Wearables",
              54900, 59900, 16, 15, true, "/images/prod_smartwatch.jpg",
              "Wide-angle LTPO3 Always-On Retina OLED display, S10 SiP chip, 50m swimproof, ECG, and sleep apnea alerts.",
              List.of(spec("Display", "46mm Wide-Angle LTPO3 OLED"), spec("Chip", "S10 SiP Dual-Core"), spec("Waterproof", "50m Swimproof"), spec("Sensors", "ECG, Blood Oxygen, Temp")),
              List.of(
                  variant("var-aw10-blk", "Jet Black", "46mm GPS+Cell", "#0F172A", 54900, 59900, 10, "/images/prod_smartwatch.jpg"),
                  variant("var-aw10-ti", "Natural Titanium", "46mm GPS+Cell", "#94A3B8", 64900, 69900, 6, "/images/prod_smartwatch.jpg")
              )
          )
      );

      for (ShopProduct p : extras) {
        jdbc.update(
            """
            INSERT INTO products (
              id, sku, name, brand, category, price, mrp, sellable_stock, refurb_stock, scrap_count,
              return_window_days, is_returnable, reference_image_url, description, specs, variants, version
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, 1)
            ON DUPLICATE KEY UPDATE
              name = VALUES(name),
              brand = VALUES(brand),
              category = VALUES(category),
              price = VALUES(price),
              mrp = VALUES(mrp),
              reference_image_url = VALUES(reference_image_url),
              description = VALUES(description),
              specs = VALUES(specs),
              variants = COALESCE(variants, VALUES(variants))
            """,
            p.id, p.sku, p.name, p.brand, p.category, p.price, p.mrp, p.sellableStock,
            p.returnWindowDays, p.isReturnable ? 1 : 0, p.referenceImageUrl, p.description,
            writeJson(p.specs), writeJson(p.variants)
        );
      }
    } catch (Exception ignored) {
      // Ignore in test contexts where products table is absent
    }
  }

  private static ShopProduct buildCatalogProduct(
      String id, String sku, String name, String brand, String category,
      double price, double mrp, int stock, int windowDays, boolean returnable,
      String imageUrl, String description, List<ProductSpec> specs, List<ProductVariant> variants
  ) {
    ShopProduct p = new ShopProduct();
    p.id = id;
    p.sku = sku;
    p.name = name;
    p.brand = brand;
    p.category = category;
    p.price = price;
    p.mrp = mrp;
    p.sellableStock = stock;
    p.returnWindowDays = windowDays;
    p.isReturnable = returnable;
    p.referenceImageUrl = imageUrl;
    p.description = description;
    p.specs = specs;
    p.variants = variants;
    return p;
  }

  private static ProductSpec spec(String label, String value) {
    ProductSpec s = new ProductSpec();
    s.label = label;
    s.value = value;
    return s;
  }

  private static ProductVariant variant(
      String id, String name, String storage, String colorHex,
      double price, double mrp, int stock, String image
  ) {
    ProductVariant v = new ProductVariant();
    v.id = id;
    v.name = name;
    v.storage = storage;
    v.colorHex = colorHex;
    v.price = price;
    v.mrp = mrp;
    v.stock = stock;
    v.images = List.of(image);
    return v;
  }

  private void ensureColumn(String table, String column, String ddl) {
    try {
      Integer count = jdbc.queryForObject(
          "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
          Integer.class,
          table,
          column
      );
      if (count != null && count == 0) {
        jdbc.execute(ddl);
      }
    } catch (Exception ignored) {
      // Table may not exist yet in unit test H2/mock contexts
    }
  }

  private void seedDefaultPersonasIfEmpty() {
    try {
      Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM users", Integer.class);
      if (count != null && count > 0) return;

      var rahul = passwordHashService.hashPassword("Demo@1234");
      var priya = passwordHashService.hashPassword("Demo@1234");
      var vikram = passwordHashService.hashPassword("Demo@1234");

      jdbc.update(
          "INSERT INTO users (id, full_name, email, role, password_salt, password_hash, fraud_risk_score, store_credit_balance) VALUES (?, ?, ?, ?, ?, ?, 0, 1500.00)",
          "usr-rahul", "Rahul Sharma", "rahul.sharma@gmail.com", "CUSTOMER", rahul.salt(), rahul.hash()
      );
      jdbc.update(
          "INSERT INTO users (id, full_name, email, role, password_salt, password_hash, fraud_risk_score, store_credit_balance) VALUES (?, ?, ?, ?, ?, ?, 0, 0.00)",
          "usr-priya", "Priya Nair", "priya.nair@support.intellireturn", "SUPPORT_AGENT", priya.salt(), priya.hash()
      );
      jdbc.update(
          "INSERT INTO users (id, full_name, email, role, password_salt, password_hash, fraud_risk_score, store_credit_balance) VALUES (?, ?, ?, ?, ?, ?, 0, 0.00)",
          "usr-vikram", "Vikram Deshmukh", "vikram.deshmukh@warehouse.intellireturn", "WAREHOUSE_OPS", vikram.salt(), vikram.hash()
      );
    } catch (Exception ignored) {
      // Ignore if schema not created in test profile
    }
  }

  public List<WorkspacePersona> getWorkspacePersonas() {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, full_name, email, role FROM users WHERE id IN ('usr-rahul', 'usr-priya', 'usr-vikram') ORDER BY FIELD(id, 'usr-rahul', 'usr-priya', 'usr-vikram')"
    );
    List<WorkspacePersona> out = new ArrayList<>();
    for (Map<String, Object> r : rows) {
      String fullName = String.valueOf(r.get("full_name"));
      UserRole role = UserRole.valueOf(String.valueOf(r.get("role")));
      String[] meta = ROLE_META.getOrDefault(role, new String[] { role.name(), role.name() });
      String[] parts = fullName.trim().split("\\s+");
      String initials = parts.length >= 2
          ? ("" + parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase(Locale.ROOT)
          : fullName.substring(0, Math.min(2, fullName.length())).toUpperCase(Locale.ROOT);
      out.add(new WorkspacePersona(
          String.valueOf(r.get("id")),
          fullName,
          String.valueOf(r.get("email")),
          role,
          initials,
          meta[0],
          meta[1]
      ));
    }
    return out;
  }

  public List<ShopProduct> getShopProducts() {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT * FROM products ORDER BY (variants IS NOT NULL) DESC, price DESC LIMIT 200"
    );
    List<ShopProduct> list = new ArrayList<>();
    for (Map<String, Object> row : rows) {
      ShopProduct p = new ShopProduct();
      p.id = String.valueOf(row.get("id"));
      p.sku = String.valueOf(row.get("sku"));
      p.name = String.valueOf(row.get("name"));
      p.brand = row.get("brand") != null ? String.valueOf(row.get("brand")) : "IntelliReturn Direct";
      p.category = String.valueOf(row.get("category"));
      p.price = toDouble(row.get("price"));
      p.mrp = row.get("mrp") != null ? toDouble(row.get("mrp")) : null;
      p.sellableStock = toInt(row.get("sellable_stock"));
      p.returnWindowDays = toInt(row.get("return_window_days"));
      p.isReturnable = toBool(row.get("is_returnable"));
      p.referenceImageUrl = row.get("reference_image_url") != null ? String.valueOf(row.get("reference_image_url")) : null;
      p.description = row.get("description") != null ? String.valueOf(row.get("description")) : null;
      p.specs = parseJson(row.get("specs"), new TypeReference<>() {}, List.of());
      p.variants = parseJson(row.get("variants"), new TypeReference<>() {}, List.of());
      if (p.variants.isEmpty()) {
        ProductVariant v = new ProductVariant();
        v.id = "var-" + p.sku.toLowerCase(Locale.ROOT) + "-std";
        v.name = "Standard Edition";
        v.storage = "Standard";
        v.price = p.price;
        v.mrp = p.mrp != null ? p.mrp : Math.round(p.price * 1.15);
        v.stock = p.sellableStock;
        v.images = p.referenceImageUrl != null ? List.of(p.referenceImageUrl) : List.of();
        p.variants = List.of(v);
      }
      list.add(p);
    }
    return list;
  }

  public record CheckoutItemRequest(String productId, String variantId, int quantity) {}

  public double estimateOrderSubtotal(List<CheckoutItemRequest> items) {
    if (items == null || items.isEmpty()) return 0.0;
    double total = 0.0;
    for (CheckoutItemRequest req : items) {
      int qty = Math.max(1, req.quantity());
      List<Map<String, Object>> rows = jdbc.queryForList("SELECT price, variants FROM products WHERE id = ? LIMIT 1", req.productId());
      if (rows.isEmpty()) continue;
      Map<String, Object> prod = rows.getFirst();
      List<ProductVariant> variants = parseJson(prod.get("variants"), new TypeReference<>() {}, List.of());
      ProductVariant chosen = null;
      if (req.variantId() != null && !req.variantId().isBlank()) {
        chosen = variants.stream().filter(v -> req.variantId().equals(v.id)).findFirst().orElse(null);
      }
      if (chosen == null && !variants.isEmpty()) chosen = variants.getFirst();
      double unitPrice = chosen != null ? chosen.price : toDouble(prod.get("price"));
      total += unitPrice * qty;
    }
    return RmaEngineService.round2(total);
  }

  @Transactional
  public OrderRecord createCustomerOrder(String customerId, List<CheckoutItemRequest> items) {
    return createCustomerOrderWithCheckout(
        customerId, items, false, null, 0.0, "UPI / Instant Pay", null,
        "Flat 208, Whitefield Main Rd, Bengaluru 560066"
    );
  }

  @Transactional
  public OrderRecord createCustomerOrderWithCheckout(
      String customerId,
      List<CheckoutItemRequest> items,
      boolean applyStoreCredit,
      String promoCode,
      double rawPromoDiscount,
      String rawPaymentMethod,
      String rawEmiPlan,
      String deliveryAddress
  ) {
    if (items == null || items.isEmpty()) {
      throw new IllegalArgumentException("At least one product is required to place an order.");
    }

    List<OrderItemRecord> orderItems = new ArrayList<>();
    double totalAmount = 0.0;

    for (CheckoutItemRequest req : items) {
      int qty = Math.max(1, req.quantity());
      List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM products WHERE id = ? LIMIT 1 FOR UPDATE", req.productId());
      if (rows.isEmpty()) {
        throw new IllegalArgumentException("Product \"" + req.productId() + "\" not found.");
      }
      Map<String, Object> prod = rows.getFirst();
      List<ProductVariant> variants = parseJson(prod.get("variants"), new TypeReference<>() {}, new ArrayList<>());
      ProductVariant chosen = null;
      if (req.variantId() != null && !req.variantId().isBlank()) {
        chosen = variants.stream().filter(v -> req.variantId().equals(v.id)).findFirst().orElse(null);
      }
      if (chosen == null && !variants.isEmpty()) {
        chosen = variants.getFirst();
      }

      int available = chosen != null ? chosen.stock : toInt(prod.get("sellable_stock"));
      if (available < qty) {
        throw new IllegalStateException("Insufficient stock for " + prod.get("name") + " (" + available + " available, " + qty + " requested).");
      }

      if (chosen != null) {
        chosen.stock = Math.max(0, chosen.stock - qty);
      }
      int nextTotalStock = Math.max(0, toInt(prod.get("sellable_stock")) - qty);
      int currentVersion = toInt(prod.get("version"));
      String nextVariantsJson = variants.isEmpty() ? null : writeJson(variants);
      int updated = jdbc.update(
          "UPDATE products SET sellable_stock = ?, variants = ?, version = ? WHERE id = ? AND version = ?",
          nextTotalStock, nextVariantsJson, currentVersion + 1, prod.get("id"), currentVersion
      );
      if (updated == 0) {
        throw new OptimisticLockException("ProductInventory", String.valueOf(prod.get("sku")));
      }

      double unitPrice = chosen != null ? chosen.price : toDouble(prod.get("price"));
      String variantName = chosen != null ? (chosen.name + " · " + chosen.storage) : null;
      String refImg = (chosen != null && chosen.images != null && !chosen.images.isEmpty())
          ? chosen.images.getFirst()
          : (prod.get("reference_image_url") != null ? String.valueOf(prod.get("reference_image_url")) : null);

      totalAmount += unitPrice * qty;
      OrderItemRecord oi = new OrderItemRecord();
      oi.id = "oi-" + UUID.randomUUID().toString().substring(0, 8);
      oi.productId = String.valueOf(prod.get("id"));
      oi.productName = String.valueOf(prod.get("name"));
      oi.sku = String.valueOf(prod.get("sku"));
      oi.category = String.valueOf(prod.get("category"));
      oi.unitPrice = unitPrice;
      oi.quantityPurchased = qty;
      oi.quantityReturned = 0;
      oi.isReturnable = toBool(prod.get("is_returnable"));
      oi.returnWindowDays = toInt(prod.get("return_window_days"));
      oi.referenceImageUrl = refImg;
      oi.variantId = chosen != null ? chosen.id : null;
      oi.variantName = variantName;
      orderItems.add(oi);
    }

    totalAmount = RmaEngineService.round2(totalAmount);
    double promoDiscount = (promoCode != null && !promoCode.isBlank())
        ? RmaEngineService.round2(Math.min(totalAmount, Math.max(0.0, rawPromoDiscount)))
        : 0.0;
    double afterPromo = RmaEngineService.round2(Math.max(0.0, totalAmount - promoDiscount));

    List<Double> walletRows = jdbc.query(
        "SELECT store_credit_balance FROM users WHERE id = ? LIMIT 1 FOR UPDATE",
        (rs, idx) -> rs.getDouble("store_credit_balance"),
        customerId
    );
    double walletBalance = walletRows.isEmpty() ? 0.0 : RmaEngineService.round2(walletRows.getFirst());
    double storeCreditApplied = 0.0;
    double remainingStoreCredit = walletBalance;
    if (applyStoreCredit && walletBalance > 0 && afterPromo > 0) {
      storeCreditApplied = RmaEngineService.round2(Math.min(walletBalance, afterPromo));
      remainingStoreCredit = RmaEngineService.round2(walletBalance - storeCreditApplied);
      jdbc.update("UPDATE users SET store_credit_balance = ? WHERE id = ?", remainingStoreCredit, customerId);
    }

    double netPayable = RmaEngineService.round2(Math.max(0.0, afterPromo - storeCreditApplied));
    String paymentMethod = (netPayable == 0.0 && storeCreditApplied > 0)
        ? "IntelliReturn Wallet"
        : rawPaymentMethod;
    String emiPlan = (netPayable == 0.0 && storeCreditApplied > 0) ? null : rawEmiPlan;

    String todayIso = LocalDate.now().toString();
    String orderId = "ord-" + UUID.randomUUID().toString().substring(0, 6);
    String orderNumber = "ORD-2026-" + (1000 + new Random().nextInt(9000));
    String trackingNumber = "DLV-IND-" + (100000 + new Random().nextInt(900000));

    jdbc.update(
        "INSERT INTO orders (id, order_number, customer_id, delivered_date, total_amount, status, tracking_number, payment_method, emi_plan, delivery_address, store_credit_applied, net_payable, promo_code, promo_discount) VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?)",
        orderId, orderNumber, customerId, todayIso, totalAmount, trackingNumber,
        paymentMethod, emiPlan, deliveryAddress, storeCreditApplied, netPayable, promoCode, promoDiscount
    );

    for (OrderItemRecord item : orderItems) {
      jdbc.update(
          "INSERT INTO order_items (id, order_id, product_id, product_name, sku, category, unit_price, quantity_purchased, quantity_returned, is_returnable, return_window_days, reference_image_url, variant_id, variant_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)",
          item.id, orderId, item.productId, item.productName, item.sku, item.category,
          item.unitPrice, item.quantityPurchased, item.isReturnable ? 1 : 0, item.returnWindowDays,
          item.referenceImageUrl, item.variantId, item.variantName
      );
    }

    OrderRecord ord = new OrderRecord();
    ord.id = orderId;
    ord.orderNumber = orderNumber;
    ord.customerId = customerId;
    ord.deliveredDate = todayIso;
    ord.totalAmount = totalAmount;
    ord.status = "PLACED";
    ord.trackingNumber = trackingNumber;
    ord.paymentMethod = paymentMethod;
    ord.emiPlan = emiPlan;
    ord.deliveryAddress = deliveryAddress;
    ord.promoCode = promoCode;
    ord.promoDiscount = promoDiscount;
    ord.storeCreditApplied = storeCreditApplied;
    ord.netPayable = netPayable;
    ord.remainingStoreCredit = remainingStoreCredit;
    ord.orderItems = orderItems;
    return ord;
  }

  @Transactional
  public String dispatchReplacementUnit(String productId, String exchangeVariant, int quantity) {
    int qty = Math.max(1, quantity);
    List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM products WHERE id = ? LIMIT 1 FOR UPDATE", productId);
    if (rows.isEmpty()) return null;
    Map<String, Object> prod = rows.getFirst();
    List<ProductVariant> variants = parseJson(prod.get("variants"), new TypeReference<>() {}, new ArrayList<>());
    ProductVariant targetVar = null;
    if (exchangeVariant != null && !exchangeVariant.isBlank()) {
      for (ProductVariant v : variants) {
        if ((v.name + " · " + v.storage).equals(exchangeVariant) || v.name.equals(exchangeVariant)) {
          targetVar = v;
          break;
        }
      }
    }
    if (targetVar == null && !variants.isEmpty()) targetVar = variants.getFirst();
    int available = targetVar != null ? targetVar.stock : toInt(prod.get("sellable_stock"));
    if (available < qty) {
      throw new IllegalStateException(
          "Insufficient stock for replacement unit " + prod.get("name") + " (" + available + " available, " + qty + " requested)."
      );
    }
    if (targetVar != null) {
      targetVar.stock = Math.max(0, targetVar.stock - qty);
    }
    int nextSellable = Math.max(0, toInt(prod.get("sellable_stock")) - qty);
    int curVer = toInt(prod.get("version"));
    int affected = jdbc.update(
        "UPDATE products SET sellable_stock = ?, variants = ?, version = ? WHERE id = ? AND version = ?",
        nextSellable, variants.isEmpty() ? null : writeJson(variants), curVer + 1, prod.get("id"), curVer
    );
    if (affected == 0) {
      throw new OptimisticLockException("ProductInventory", String.valueOf(prod.get("sku")));
    }
    return "Outbound exchange unit dispatched (" + (exchangeVariant != null ? exchangeVariant : (targetVar != null ? targetVar.name : "Standard")) + ", sellable_stock -" + qty + ")";
  }

  public UserRecord findUserByEmail(String email) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, full_name, email, role, password_salt, password_hash, store_credit_balance, fraud_risk_score FROM users WHERE email = ? LIMIT 1",
        email.toLowerCase(Locale.ROOT)
    );
    return rows.isEmpty() ? null : mapUserRow(rows.getFirst());
  }

  public UserRecord findUserById(String id) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, full_name, email, role, password_salt, password_hash, store_credit_balance, fraud_risk_score FROM users WHERE id = ? LIMIT 1",
        id
    );
    return rows.isEmpty() ? null : mapUserRow(rows.getFirst());
  }

  public UserRecord createUser(UserRecord user) {
    jdbc.update(
        "INSERT INTO users (id, full_name, email, role, password_salt, password_hash, fraud_risk_score, store_credit_balance) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
        user.id, user.fullName, user.email.toLowerCase(Locale.ROOT), user.role.name(),
        user.passwordSalt, user.passwordHash, user.storeCreditBalance
    );
    return user;
  }

  public void createSampleOrderForCustomer(String customerId) {
    List<Map<String, Object>> prods = jdbc.queryForList("SELECT * FROM products WHERE is_returnable = 1 LIMIT 1");
    if (prods.isEmpty()) return;
    Map<String, Object> prod = prods.getFirst();
    String todayIso = LocalDate.now().toString();
    String orderId = "ord-" + UUID.randomUUID().toString().substring(0, 6);
    String orderNumber = "ORD-2026-" + (9000 + new Random().nextInt(900));
    double price = toDouble(prod.get("price"));

    jdbc.update(
        "INSERT INTO orders (id, order_number, customer_id, delivered_date, total_amount, status) VALUES (?, ?, ?, ?, ?, 'DELIVERED')",
        orderId, orderNumber, customerId, todayIso, price
    );
    jdbc.update(
        "INSERT INTO order_items (id, order_id, product_id, product_name, sku, category, unit_price, quantity_purchased, quantity_returned, is_returnable, return_window_days, reference_image_url) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?)",
        "oi-" + UUID.randomUUID().toString().substring(0, 8),
        orderId, prod.get("id"), prod.get("name"), prod.get("sku"), prod.get("category"),
        price, toInt(prod.get("return_window_days")), prod.get("reference_image_url")
    );
  }

  public List<OrderRecord> getOrdersByCustomerId(String customerId) {
    List<Map<String, Object>> orderRows = jdbc.queryForList(
        "SELECT * FROM orders WHERE customer_id = ? ORDER BY delivered_date DESC, created_at DESC",
        customerId
    );
    if (orderRows.isEmpty()) return List.of();
    List<String> orderIds = orderRows.stream().map(r -> String.valueOf(r.get("id"))).toList();
    String placeholders = String.join(",", Collections.nCopies(orderIds.size(), "?"));
    List<Map<String, Object>> itemRows = jdbc.queryForList(
        "SELECT * FROM order_items WHERE order_id IN (" + placeholders + ")",
        orderIds.toArray()
    );

    Map<String, List<OrderItemRecord>> byOrder = new HashMap<>();
    for (Map<String, Object> row : itemRows) {
      byOrder.computeIfAbsent(String.valueOf(row.get("order_id")), k -> new ArrayList<>())
          .add(mapOrderItem(row));
    }

    List<OrderRecord> result = new ArrayList<>();
    for (Map<String, Object> o : orderRows) {
      OrderRecord rec = mapOrderRecord(o, byOrder.getOrDefault(String.valueOf(o.get("id")), List.of()));
      result.add(rec);
    }
    return result;
  }

  public OrderRecord findOrderForCustomer(String orderId, String customerId) {
    List<Map<String, Object>> orderRows = jdbc.queryForList(
        "SELECT * FROM orders WHERE id = ? AND customer_id = ? LIMIT 1",
        orderId, customerId
    );
    if (orderRows.isEmpty()) return null;
    Map<String, Object> o = orderRows.getFirst();
    List<Map<String, Object>> itemRows = jdbc.queryForList(
        "SELECT * FROM order_items WHERE order_id = ?",
        orderId
    );
    return mapOrderRecord(o, itemRows.stream().map(this::mapOrderItem).toList());
  }

  private OrderRecord mapOrderRecord(Map<String, Object> o, List<OrderItemRecord> items) {
    OrderRecord rec = new OrderRecord();
    rec.id = String.valueOf(o.get("id"));
    rec.orderNumber = String.valueOf(o.get("order_number"));
    rec.customerId = String.valueOf(o.get("customer_id"));
    rec.deliveredDate = String.valueOf(o.get("delivered_date")).substring(0, 10);
    rec.totalAmount = toDouble(o.get("total_amount"));
    rec.status = o.get("status") != null ? String.valueOf(o.get("status")) : "DELIVERED";
    rec.trackingNumber = o.get("tracking_number") != null ? String.valueOf(o.get("tracking_number")) : ("DLV-" + rec.orderNumber);
    rec.paymentMethod = o.get("payment_method") != null ? String.valueOf(o.get("payment_method")) : null;
    rec.emiPlan = o.get("emi_plan") != null ? String.valueOf(o.get("emi_plan")) : null;
    rec.deliveryAddress = o.get("delivery_address") != null ? String.valueOf(o.get("delivery_address")) : null;
    rec.storeCreditApplied = o.get("store_credit_applied") != null ? toDouble(o.get("store_credit_applied")) : 0.0;
    rec.netPayable = o.get("net_payable") != null ? toDouble(o.get("net_payable")) : rec.totalAmount;
    rec.promoCode = o.get("promo_code") != null ? String.valueOf(o.get("promo_code")) : null;
    rec.promoDiscount = o.get("promo_discount") != null ? toDouble(o.get("promo_discount")) : 0.0;
    rec.orderItems = items;
    return rec;
  }

  @Transactional
  public OrderRecord advanceOrderDelivery(String orderId, String customerId, boolean deliverImmediately) {
    OrderRecord current = findOrderForCustomer(orderId, customerId);
    if (current == null) return null;
    String curStatus = current.status != null ? current.status : "DELIVERED";
    String nextStatus;
    if (deliverImmediately) {
      nextStatus = "DELIVERED";
    } else {
      nextStatus = switch (curStatus) {
        case "PLACED" -> "SHIPPED";
        case "SHIPPED" -> "OUT_FOR_DELIVERY";
        case "OUT_FOR_DELIVERY" -> "DELIVERED";
        default -> curStatus;
      };
    }
    String deliveredDate = "DELIVERED".equals(nextStatus) ? LocalDate.now().toString() : current.deliveredDate;
    jdbc.update(
        "UPDATE orders SET status = ?, delivered_date = ? WHERE id = ? AND customer_id = ?",
        nextStatus, deliveredDate, orderId, customerId
    );
    return findOrderForCustomer(orderId, customerId);
  }

  public List<UserAddress> getUserAddresses(String userId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, user_id, label, recipient_name, phone, address_line, city, state_name, pincode, is_default FROM user_addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC",
        userId
    );
    List<UserAddress> out = new ArrayList<>();
    for (Map<String, Object> r : rows) {
      out.add(new UserAddress(
          String.valueOf(r.get("id")),
          String.valueOf(r.get("user_id")),
          String.valueOf(r.get("label")),
          String.valueOf(r.get("recipient_name")),
          String.valueOf(r.get("phone")),
          String.valueOf(r.get("address_line")),
          String.valueOf(r.get("city")),
          String.valueOf(r.get("state_name")),
          String.valueOf(r.get("pincode")),
          toBool(r.get("is_default"))
      ));
    }
    return out;
  }

  @Transactional
  public UserAddress addUserAddress(
      String userId, String label, String recipientName, String phone,
      String addressLine, String city, String stateName, String pincode, boolean makeDefault
  ) {
    List<UserAddress> existing = getUserAddresses(userId);
    boolean effectiveDefault = makeDefault || existing.isEmpty();
    if (effectiveDefault) {
      jdbc.update("UPDATE user_addresses SET is_default = 0 WHERE user_id = ?", userId);
    }
    String id = "addr-" + UUID.randomUUID().toString().substring(0, 8);
    jdbc.update(
        "INSERT INTO user_addresses (id, user_id, label, recipient_name, phone, address_line, city, state_name, pincode, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, userId, label, recipientName, phone, addressLine, city, stateName, pincode, effectiveDefault ? 1 : 0
    );
    return new UserAddress(id, userId, label, recipientName, phone, addressLine, city, stateName, pincode, effectiveDefault);
  }

  @Transactional
  public List<UserAddress> setDefaultUserAddress(String userId, String addressId) {
    jdbc.update("UPDATE user_addresses SET is_default = 0 WHERE user_id = ?", userId);
    jdbc.update("UPDATE user_addresses SET is_default = 1 WHERE id = ? AND user_id = ?", addressId, userId);
    return getUserAddresses(userId);
  }

  @Transactional
  public List<UserAddress> deleteUserAddress(String userId, String addressId) {
    jdbc.update("DELETE FROM user_addresses WHERE id = ? AND user_id = ?", addressId, userId);
    List<UserAddress> remaining = getUserAddresses(userId);
    if (!remaining.isEmpty() && remaining.stream().noneMatch(UserAddress::isDefault)) {
      jdbc.update("UPDATE user_addresses SET is_default = 1 WHERE id = ?", remaining.getFirst().id());
      remaining = getUserAddresses(userId);
    }
    return remaining;
  }

  @Transactional
  public RmaRecord submitCustomerRmaAtomic(RmaRecord r, String orderItemId, int quantity, int newCustomerRiskScore) {
    List<Map<String, Object>> oiRows = jdbc.queryForList(
        "SELECT order_id, quantity_purchased, quantity_returned FROM order_items WHERE id = ? LIMIT 1 FOR UPDATE",
        orderItemId
    );
    if (oiRows.isEmpty()) {
      throw new ApiException(HttpStatus.NOT_FOUND, "Not Found", "Order item not found.");
    }
    Map<String, Object> oi = oiRows.getFirst();
    int purchased = toInt(oi.get("quantity_purchased"));
    int returned = toInt(oi.get("quantity_returned"));
    int remaining = Math.max(0, purchased - returned);
    if (quantity > remaining) {
      throw new ApiException(
          HttpStatus.CONFLICT,
          "Return Quantity Exceeded",
          "Requested return quantity (" + quantity + ") exceeds remaining returnable quantity (" + remaining + ")."
      );
    }

    jdbc.update(
        "UPDATE order_items SET quantity_returned = quantity_returned + ? WHERE id = ?",
        quantity, orderItemId
    );

    String orderId = String.valueOf(oi.get("order_id"));
    List<Map<String, Object>> allItems = jdbc.queryForList(
        "SELECT quantity_purchased, quantity_returned FROM order_items WHERE order_id = ?",
        orderId
    );
    boolean allReturned = !allItems.isEmpty() && allItems.stream()
        .allMatch(row -> toInt(row.get("quantity_returned")) >= toInt(row.get("quantity_purchased")));
    boolean anyReturned = allItems.stream().anyMatch(row -> toInt(row.get("quantity_returned")) > 0);
    if (allReturned) {
      jdbc.update("UPDATE orders SET status = 'RETURNED' WHERE id = ?", orderId);
    } else if (anyReturned) {
      jdbc.update("UPDATE orders SET status = 'PARTIALLY_RETURNED' WHERE id = ?", orderId);
    }

    List<String> codes = jdbc.queryForList("SELECT rma_code FROM rma_requests FOR UPDATE", String.class);
    String[] codeAlloc = engine.allocateNextRmaCode(codes);
    r.id = codeAlloc[1];
    r.rmaCode = codeAlloc[2];
    r.trackingNumber = "TRK-DLV-" + codeAlloc[0] + "91";

    createRma(r);
    updateUserFraudRiskScore(r.customerId, newCustomerRiskScore);
    return r;
  }

  public void incrementOrderItemReturned(String orderItemId, int deltaQty) {
    jdbc.update(
        "UPDATE order_items SET quantity_returned = quantity_returned + ? WHERE id = ?",
        deltaQty, orderItemId
    );
  }

  public int[] getCustomerReturnStats(String customerId) {
    Timestamp thirtyDaysAgo = Timestamp.from(Instant.now().minusSeconds(30L * 24 * 3600));
    Integer risk = jdbc.queryForObject(
        "SELECT fraud_risk_score FROM users WHERE id = ? LIMIT 1",
        Integer.class,
        customerId
    );
    Integer count30d = jdbc.queryForObject(
        "SELECT COUNT(*) FROM rma_requests WHERE customer_id = ? AND created_at >= ?",
        Integer.class,
        customerId, thirtyDaysAgo
    );
    return new int[] { count30d != null ? count30d : 0, risk != null ? risk : 0 };
  }

  public void updateUserFraudRiskScore(String customerId, int newScore) {
    int clamped = Math.max(0, Math.min(100, newScore));
    jdbc.update("UPDATE users SET fraud_risk_score = ? WHERE id = ?", clamped, customerId);
  }

  public void updateOrderCheckoutMeta(
      String orderId,
      String paymentMethod,
      String emiPlan,
      String deliveryAddress,
      double storeCreditApplied,
      double netPayable,
      String promoCode,
      double promoDiscount
  ) {
    jdbc.update(
        "UPDATE orders SET payment_method = ?, emi_plan = ?, delivery_address = ?, store_credit_applied = ?, net_payable = ?, promo_code = ?, promo_discount = ? WHERE id = ?",
        paymentMethod, emiPlan, deliveryAddress, storeCreditApplied, netPayable, promoCode, promoDiscount, orderId
    );
  }

  public List<ProductReview> getProductReviews(String productId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, product_id, customer_name, rating, title, comment, verified_purchase, created_at FROM product_reviews WHERE product_id = ? ORDER BY created_at DESC",
        productId
    );
    List<ProductReview> out = new ArrayList<>();
    for (Map<String, Object> r : rows) {
      out.add(new ProductReview(
          String.valueOf(r.get("id")),
          String.valueOf(r.get("product_id")),
          String.valueOf(r.get("customer_name")),
          toInt(r.get("rating")),
          String.valueOf(r.get("title")),
          String.valueOf(r.get("comment")),
          toBool(r.get("verified_purchase")),
          toIsoString(r.get("created_at"))
      ));
    }
    return out;
  }

  public ProductReview addProductReview(
      String productId,
      String customerId,
      String customerName,
      int rating,
      String title,
      String comment
  ) {
    Integer bought = jdbc.queryForObject(
        "SELECT COUNT(*) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.customer_id = ? AND oi.product_id = ?",
        Integer.class,
        customerId, productId
    );
    boolean verified = bought != null && bought > 0;
    String id = "rev-" + UUID.randomUUID().toString().substring(0, 8);
    int safeRating = Math.max(1, Math.min(5, rating));
    jdbc.update(
        "INSERT INTO product_reviews (id, product_id, customer_id, customer_name, rating, title, comment, verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id, productId, customerId, customerName, safeRating, title, comment, verified ? 1 : 0
    );
    return new ProductReview(id, productId, customerName, safeRating, title, comment, verified, Instant.now().toString());
  }

  public List<CustomerWalletSummary> getAllCustomerWallets() {
    List<Map<String, Object>> rows = jdbc.queryForList(
        """
        SELECT u.id, u.full_name, u.email, u.store_credit_balance, u.fraud_risk_score,
               (SELECT COUNT(*) FROM orders o WHERE o.customer_id = u.id) AS order_count,
               (SELECT COUNT(*) FROM rma_requests r WHERE r.customer_id = u.id) AS rma_count
        FROM users u
        WHERE u.role = 'CUSTOMER'
        ORDER BY u.store_credit_balance DESC, u.full_name ASC
        LIMIT 500
        """
    );
    List<CustomerWalletSummary> out = new ArrayList<>();
    for (Map<String, Object> r : rows) {
      out.add(new CustomerWalletSummary(
          String.valueOf(r.get("id")),
          String.valueOf(r.get("full_name")),
          String.valueOf(r.get("email")),
          toDouble(r.get("store_credit_balance")),
          toInt(r.get("fraud_risk_score")),
          toInt(r.get("order_count")),
          toInt(r.get("rma_count"))
      ));
    }
    return out;
  }

  public double getUserStoreCreditBalance(String userId) {
    List<Double> rows = jdbc.query(
        "SELECT store_credit_balance FROM users WHERE id = ? LIMIT 1",
        (rs, idx) -> rs.getDouble("store_credit_balance"),
        userId
    );
    return rows.isEmpty() ? 0.0 : RmaEngineService.round2(rows.getFirst());
  }

  @Transactional
  public double adjustUserStoreCreditBalance(String userId, double delta) {
    List<Double> rows = jdbc.query(
        "SELECT store_credit_balance FROM users WHERE id = ? LIMIT 1 FOR UPDATE",
        (rs, idx) -> rs.getDouble("store_credit_balance"),
        userId
    );
    double current = rows.isEmpty() ? 0.0 : rows.getFirst();
    double next = RmaEngineService.round2(current + delta);
    if (delta < 0 && next < 0.0) {
      throw new ApiException(
          HttpStatus.CONFLICT,
          "Insufficient Store Credit",
          "Store Credit balance (₹" + RmaEngineService.formatInr(current) + ") is insufficient for deduction of ₹"
              + RmaEngineService.formatInr(Math.abs(delta)) + "."
      );
    }
    next = Math.max(0.0, next);
    jdbc.update("UPDATE users SET store_credit_balance = ? WHERE id = ?", next, userId);
    return next;
  }

  public List<RmaRecord> getRmasByCustomerId(String customerId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT * FROM rma_requests WHERE customer_id = ? ORDER BY created_at DESC",
        customerId
    );
    return attachAuditLogs(rows);
  }

  public List<RmaRecord> getAllRmas() {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT * FROM rma_requests ORDER BY created_at DESC LIMIT 500"
    );
    return attachAuditLogs(rows);
  }

  public RmaRecord findRmaByIdOrCode(String idOrCode) {
    String trimmed = idOrCode == null ? "" : idOrCode.trim();
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT * FROM rma_requests WHERE id = ? OR UPPER(rma_code) = UPPER(?) LIMIT 1",
        trimmed, trimmed
    );
    List<RmaRecord> attached = attachAuditLogs(rows);
    return attached.isEmpty() ? null : attached.getFirst();
  }

  public String[] allocateNextRmaCode() {
    List<String> codes = jdbc.queryForList("SELECT rma_code FROM rma_requests", String.class);
    return engine.allocateNextRmaCode(codes);
  }

  @Transactional
  public RmaRecord createRma(RmaRecord r) {
    jdbc.update(
        """
        INSERT INTO rma_requests (
          id, rma_code, order_id, order_number, order_item_id, customer_id, customer_name, customer_email,
          product_id, product_name, sku, category, quantity, unit_price, refund_amount, restocking_fee,
          status, reason_code, customer_notes, proof_image_url, reference_image_url, variant_name, exchange_variant, tracking_number,
          ai_recommended_action, ai_reasoning_summary, vision_damage_detected, vision_confidence_score,
          vision_findings, fraud_risk_score, fraud_signals, store_credit_credited, cited_policy_clauses, resolution_type, warehouse_inspection,
          version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        """,
        r.id, r.rmaCode, r.orderId, r.orderNumber, r.orderItemId, r.customerId, r.customerName, r.customerEmail,
        r.productId, r.productName, r.sku, r.category, r.quantity, r.unitPrice, r.refundAmount, r.restockingFee,
        r.status.name(), r.reasonCode.name(), r.customerNotes, r.proofImageUrl, r.referenceImageUrl, r.variantName,
        r.exchangeVariant, r.trackingNumber, r.aiRecommendedAction.name(), r.aiReasoningSummary,
        r.visionDamageDetected ? 1 : 0, r.visionConfidenceScore, r.visionFindings, r.fraudRiskScore,
        r.fraudSignals != null && !r.fraudSignals.isEmpty() ? writeJson(r.fraudSignals) : null,
        r.storeCreditCredited ? 1 : 0, writeJson(r.citedPolicyClauses), r.resolutionType.name(),
        r.warehouseInspection != null ? writeJson(r.warehouseInspection) : null,
        toSqlTimestamp(r.createdAt), toSqlTimestamp(r.updatedAt)
    );

    for (AuditLogEntry log : r.auditLogs) {
      insertAuditLog(r.id, log);
    }
    r.version = 1;
    return r;
  }

  public record InspectionCommitResult(
      RmaRecord rma,
      InventoryDelta delta,
      InventoryRecord updatedInventory,
      String exchangeNote
  ) {}

  @Transactional
  public RmaRecord decideRmaAtomic(RmaRecord rma, AuditLogEntry log, boolean clawbackStoreCredit) {
    if (clawbackStoreCredit && rma.refundAmount > 0) {
      adjustUserStoreCreditBalance(rma.customerId, -rma.refundAmount);
      rma.storeCreditCredited = false;
    }
    return updateRmaAndAppendLogs(rma, List.of(log));
  }

  @Transactional
  public InspectionCommitResult completeInspectionAtomic(
      RmaRecord rma,
      Disposition disposition,
      List<AuditLogEntry> logs
  ) {
    InventoryRecord inv = getInventoryBySku(rma.sku, rma.productName);
    InventoryDelta delta = engine.applyAtomicInventoryUpdate(inv, disposition, rma.quantity);
    InventoryRecord updatedInv = updateInventoryBySku(rma.sku, inv);
    if (rma.warehouseInspection != null) {
      rma.warehouseInspection.inventoryDelta = delta;
    }

    String exchangeNote = null;
    if (rma.resolutionType == ResolutionType.REPLACEMENT) {
      exchangeNote = dispatchReplacementUnit(
          rma.productId,
          rma.exchangeVariant != null ? rma.exchangeVariant : rma.variantName,
          rma.quantity
      );
      if (exchangeNote != null && logs.size() > 1) {
        logs.get(1).remarks = logs.get(1).remarks + " " + exchangeNote + ".";
      }
    }

    if (rma.resolutionType == ResolutionType.STORE_CREDIT && rma.refundAmount > 0 && !rma.storeCreditCredited) {
      adjustUserStoreCreditBalance(rma.customerId, rma.refundAmount);
      rma.storeCreditCredited = true;
    }

    RmaRecord saved = updateRmaAndAppendLogs(rma, logs);
    return new InspectionCommitResult(saved, delta, updatedInv, exchangeNote);
  }

  @Transactional
  public RmaRecord updateRmaAndAppendLogs(RmaRecord rma, List<AuditLogEntry> newLogs) {
    int currentVersion = rma.version != null ? rma.version : 1;
    int updated = jdbc.update(
        """
        UPDATE rma_requests
        SET status = ?, resolution_type = ?, restocking_fee = ?, refund_amount = ?,
            tracking_number = ?, warehouse_inspection = ?, store_credit_credited = ?, updated_at = ?, version = ?
        WHERE id = ? AND version = ?
        """,
        rma.status.name(),
        rma.resolutionType.name(),
        rma.restockingFee,
        rma.refundAmount,
        rma.trackingNumber,
        rma.warehouseInspection != null ? writeJson(rma.warehouseInspection) : null,
        rma.storeCreditCredited ? 1 : 0,
        toSqlTimestamp(rma.updatedAt),
        currentVersion + 1,
        rma.id,
        currentVersion
    );
    if (updated == 0) {
      throw new OptimisticLockException("RmaRequest", rma.rmaCode != null ? rma.rmaCode : rma.id);
    }
    rma.version = currentVersion + 1;
    for (AuditLogEntry log : newLogs) {
      insertAuditLog(rma.id, log);
    }
    return rma;
  }

  public InventoryRecord getInventoryBySku(String sku, String fallbackProductName) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT sku, name, sellable_stock, refurb_stock, scrap_count, version FROM products WHERE sku = ? LIMIT 1",
        sku
    );
    InventoryRecord inv = new InventoryRecord();
    if (rows.isEmpty()) {
      inv.sku = sku;
      inv.productName = fallbackProductName != null ? fallbackProductName : sku;
      inv.version = 1;
      return inv;
    }
    Map<String, Object> d = rows.getFirst();
    inv.sku = String.valueOf(d.get("sku"));
    inv.productName = String.valueOf(d.get("name"));
    inv.sellableStock = toInt(d.get("sellable_stock"));
    inv.refurbStock = toInt(d.get("refurb_stock"));
    inv.scrapCount = toInt(d.get("scrap_count"));
    inv.version = toInt(d.get("version"));
    return inv;
  }

  public InventoryRecord updateInventoryBySku(String sku, InventoryRecord updated) {
    int currentVersion = updated.version;
    int affected = jdbc.update(
        "UPDATE products SET sellable_stock = ?, refurb_stock = ?, scrap_count = ?, version = ? WHERE sku = ? AND version = ?",
        updated.sellableStock, updated.refurbStock, updated.scrapCount, currentVersion + 1, sku, currentVersion
    );
    if (affected == 0) {
      throw new OptimisticLockException("ProductInventory", sku);
    }
    updated.version = currentVersion + 1;
    return updated;
  }

  public String saveProofImage(byte[] bytes, String mimeType) throws IOException {
    if (bytes == null || bytes.length == 0) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Invalid Image File", "Uploaded image is empty.");
    }
    if (bytes.length > 8 * 1024 * 1024) {
      throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "Payload Too Large", "Uploaded image exceeds 8 MB limit.");
    }
    String ext = detectImageExtension(bytes);
    if (ext == null) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "Invalid Image File", "Only valid JPEG, PNG, or WEBP images are allowed.");
    }
    Files.createDirectories(uploadsDir);
    String fileId = "proof-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    Files.write(uploadsDir.resolve(fileId + "." + ext), bytes);
    return "/api/uploads/" + fileId;
  }

  private static String detectImageExtension(byte[] b) {
    if (b.length >= 3 && (b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) {
      return "jpg";
    }
    if (b.length >= 8
        && (b[0] & 0xFF) == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47
        && b[4] == 0x0D && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A) {
      return "png";
    }
    if (b.length >= 12
        && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
        && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') {
      return "webp";
    }
    return null;
  }

  public record UploadedProof(byte[] bytes, String mimeType) {}

  public UploadedProof loadProofImage(String id) throws IOException {
    String safeId = id.replaceAll("[^a-zA-Z0-9_-]", "");
    List<String[]> candidates = List.of(
        new String[] { "jpg", "image/jpeg" },
        new String[] { "png", "image/png" },
        new String[] { "webp", "image/webp" }
    );
    for (String[] c : candidates) {
      Path p = uploadsDir.resolve(safeId + "." + c[0]);
      if (Files.exists(p)) {
        return new UploadedProof(Files.readAllBytes(p), c[1]);
      }
    }
    return null;
  }

  private void insertAuditLog(String rmaId, AuditLogEntry log) {
    jdbc.update(
        "INSERT INTO rma_audit_logs (id, rma_id, from_status, to_status, actor_type, actor_name, remarks, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        log.id, rmaId, log.fromStatus != null ? log.fromStatus.name() : null, log.toStatus.name(),
        log.actorType.name(), log.actorName, log.remarks, toSqlTimestamp(log.timestamp)
    );
  }

  private List<RmaRecord> attachAuditLogs(List<Map<String, Object>> rmaRows) {
    if (rmaRows.isEmpty()) return List.of();
    List<String> rmaIds = rmaRows.stream().map(r -> String.valueOf(r.get("id"))).toList();
    String placeholders = String.join(",", Collections.nCopies(rmaIds.size(), "?"));
    List<Map<String, Object>> logRows = jdbc.queryForList(
        "SELECT * FROM rma_audit_logs WHERE rma_id IN (" + placeholders + ") ORDER BY timestamp ASC",
        rmaIds.toArray()
    );

    Map<String, List<AuditLogEntry>> logsByRma = new HashMap<>();
    for (Map<String, Object> l : logRows) {
      AuditLogEntry e = new AuditLogEntry();
      e.id = String.valueOf(l.get("id"));
      e.fromStatus = l.get("from_status") != null ? RmaStatus.valueOf(String.valueOf(l.get("from_status"))) : null;
      e.toStatus = RmaStatus.valueOf(String.valueOf(l.get("to_status")));
      e.actorType = ActorType.valueOf(String.valueOf(l.get("actor_type")));
      e.actorName = String.valueOf(l.get("actor_name"));
      e.remarks = l.get("remarks") != null ? String.valueOf(l.get("remarks")) : "";
      e.timestamp = toIsoString(l.get("timestamp"));
      logsByRma.computeIfAbsent(String.valueOf(l.get("rma_id")), k -> new ArrayList<>()).add(e);
    }

    List<RmaRecord> out = new ArrayList<>();
    for (Map<String, Object> row : rmaRows) {
      RmaRecord r = new RmaRecord();
      r.id = String.valueOf(row.get("id"));
      r.rmaCode = String.valueOf(row.get("rma_code"));
      r.orderId = String.valueOf(row.get("order_id"));
      r.orderNumber = String.valueOf(row.get("order_number"));
      r.orderItemId = String.valueOf(row.get("order_item_id"));
      r.customerId = String.valueOf(row.get("customer_id"));
      r.customerName = String.valueOf(row.get("customer_name"));
      r.customerEmail = String.valueOf(row.get("customer_email"));
      r.productId = String.valueOf(row.get("product_id"));
      r.productName = String.valueOf(row.get("product_name"));
      r.sku = String.valueOf(row.get("sku"));
      r.category = String.valueOf(row.get("category"));
      r.quantity = toInt(row.get("quantity"));
      r.unitPrice = toDouble(row.get("unit_price"));
      r.refundAmount = toDouble(row.get("refund_amount"));
      r.restockingFee = toDouble(row.get("restocking_fee"));
      r.status = RmaStatus.valueOf(String.valueOf(row.get("status")));
      r.reasonCode = ReasonCode.valueOf(String.valueOf(row.get("reason_code")));
      r.customerNotes = row.get("customer_notes") != null ? String.valueOf(row.get("customer_notes")) : "";
      r.proofImageUrl = row.get("proof_image_url") != null ? String.valueOf(row.get("proof_image_url")) : null;
      r.referenceImageUrl = row.get("reference_image_url") != null ? String.valueOf(row.get("reference_image_url")) : null;
      r.variantName = row.get("variant_name") != null ? String.valueOf(row.get("variant_name")) : null;
      r.exchangeVariant = row.get("exchange_variant") != null ? String.valueOf(row.get("exchange_variant")) : null;
      r.trackingNumber = row.get("tracking_number") != null ? String.valueOf(row.get("tracking_number")) : "N/A";
      r.aiRecommendedAction = AiRecommendedAction.valueOf(String.valueOf(row.get("ai_recommended_action")));
      r.aiReasoningSummary = row.get("ai_reasoning_summary") != null ? String.valueOf(row.get("ai_reasoning_summary")) : "";
      r.visionDamageDetected = toBool(row.get("vision_damage_detected"));
      r.visionConfidenceScore = toDouble(row.get("vision_confidence_score"));
      r.visionFindings = row.get("vision_findings") != null ? String.valueOf(row.get("vision_findings")) : "";
      r.fraudRiskScore = toInt(row.get("fraud_risk_score"));
      r.fraudSignals = parseJson(row.get("fraud_signals"), new TypeReference<>() {}, new ArrayList<>());
      r.storeCreditCredited = toBool(row.get("store_credit_credited"));
      r.citedPolicyClauses = parseJson(row.get("cited_policy_clauses"), new TypeReference<>() {}, List.of());
      r.resolutionType = ResolutionType.valueOf(String.valueOf(row.get("resolution_type")));
      r.createdAt = toIsoString(row.get("created_at"));
      r.updatedAt = toIsoString(row.get("updated_at"));
      r.version = toInt(row.get("version"));
      r.auditLogs = logsByRma.getOrDefault(r.id, List.of());
      r.warehouseInspection = parseJson(row.get("warehouse_inspection"), new TypeReference<>() {}, null);
      out.add(r);
    }
    return out;
  }

  private UserRecord mapUserRow(Map<String, Object> row) {
    UserRecord u = new UserRecord();
    u.id = String.valueOf(row.get("id"));
    u.fullName = String.valueOf(row.get("full_name"));
    u.email = String.valueOf(row.get("email"));
    u.role = UserRole.valueOf(String.valueOf(row.get("role")));
    u.passwordSalt = String.valueOf(row.get("password_salt"));
    u.passwordHash = String.valueOf(row.get("password_hash"));
    u.storeCreditBalance = toDouble(row.get("store_credit_balance"));
    u.fraudRiskScore = toInt(row.get("fraud_risk_score"));
    return u;
  }

  private OrderItemRecord mapOrderItem(Map<String, Object> row) {
    OrderItemRecord oi = new OrderItemRecord();
    oi.id = String.valueOf(row.get("id"));
    oi.productId = String.valueOf(row.get("product_id"));
    oi.productName = String.valueOf(row.get("product_name"));
    oi.sku = String.valueOf(row.get("sku"));
    oi.category = String.valueOf(row.get("category"));
    oi.unitPrice = toDouble(row.get("unit_price"));
    oi.quantityPurchased = toInt(row.get("quantity_purchased"));
    oi.quantityReturned = toInt(row.get("quantity_returned"));
    oi.isReturnable = toBool(row.get("is_returnable"));
    oi.returnWindowDays = toInt(row.get("return_window_days"));
    oi.referenceImageUrl = row.get("reference_image_url") != null ? String.valueOf(row.get("reference_image_url")) : null;
    oi.variantId = row.get("variant_id") != null ? String.valueOf(row.get("variant_id")) : null;
    oi.variantName = row.get("variant_name") != null ? String.valueOf(row.get("variant_name")) : null;
    return oi;
  }

  private <T> T parseJson(Object val, TypeReference<T> ref, T fallback) {
    if (val == null) return fallback;
    try {
      String json = (val instanceof String s) ? s : mapper.writeValueAsString(val);
      return mapper.readValue(json, ref);
    } catch (Exception ex) {
      return fallback;
    }
  }

  private String writeJson(Object obj) {
    try {
      return mapper.writeValueAsString(obj);
    } catch (Exception ex) {
      throw new IllegalStateException("JSON serialization failed", ex);
    }
  }

  private static int toInt(Object o) {
    return o instanceof Number n ? n.intValue() : (o != null ? Integer.parseInt(String.valueOf(o)) : 0);
  }

  private static double toDouble(Object o) {
    return o instanceof Number n ? n.doubleValue() : (o != null ? Double.parseDouble(String.valueOf(o)) : 0.0);
  }

  private static boolean toBool(Object o) {
    if (o instanceof Boolean b) return b;
    if (o instanceof Number n) return n.intValue() != 0;
    return o != null && Boolean.parseBoolean(String.valueOf(o));
  }

  private static Timestamp toSqlTimestamp(String iso) {
    if (iso == null || iso.isBlank()) return Timestamp.from(Instant.now());
    try {
      return Timestamp.from(Instant.parse(iso));
    } catch (Exception ex) {
      return Timestamp.from(Instant.now());
    }
  }

  public List<UserNotification> getUserNotifications(String userId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, user_id, title, message, category, target_tab, is_read, created_at FROM user_notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30",
        userId
    );
    List<UserNotification> out = new ArrayList<>();
    for (Map<String, Object> r : rows) {
      out.add(new UserNotification(
          String.valueOf(r.get("id")),
          String.valueOf(r.get("user_id")),
          String.valueOf(r.get("title")),
          String.valueOf(r.get("message")),
          String.valueOf(r.get("category")),
          r.get("target_tab") != null ? String.valueOf(r.get("target_tab")) : null,
          toBool(r.get("is_read")),
          toIsoString(r.get("created_at"))
      ));
    }
    return out;
  }

  public void createNotification(String userId, String title, String message, String category, String targetTab) {
    if (userId == null || userId.isBlank()) return;
    try {
      String id = "notif-" + UUID.randomUUID().toString().substring(0, 8);
      jdbc.update(
          "INSERT INTO user_notifications (id, user_id, title, message, category, target_tab, is_read) VALUES (?, ?, ?, ?, ?, ?, 0)",
          id, userId, title, message, category != null ? category : "INFO", targetTab
      );
    } catch (Exception ignored) {
      // Non-fatal if user_notifications isn't available in unit test
    }
  }

  public void notifyRole(UserRole role, String title, String message, String category, String targetTab) {
    try {
      List<Map<String, Object>> users = jdbc.queryForList(
          "SELECT id FROM users WHERE role = ?",
          role.name()
      );
      for (Map<String, Object> u : users) {
        createNotification(String.valueOf(u.get("id")), title, message, category, targetTab);
      }
    } catch (Exception ignored) {
      // Non-fatal
    }
  }

  public List<UserNotification> markNotificationRead(String userId, String notifId) {
    jdbc.update("UPDATE user_notifications SET is_read = 1 WHERE id = ? AND user_id = ?", notifId, userId);
    return getUserNotifications(userId);
  }

  public List<UserNotification> markAllNotificationsRead(String userId) {
    jdbc.update("UPDATE user_notifications SET is_read = 1 WHERE user_id = ?", userId);
    return getUserNotifications(userId);
  }

  @Transactional
  public ShopProduct adjustProductStock(String productId, int deltaSellable, int deltaRefurb) {
    List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM products WHERE id = ? LIMIT 1 FOR UPDATE", productId);
    if (rows.isEmpty()) return null;
    Map<String, Object> prod = rows.getFirst();
    int curSellable = toInt(prod.get("sellable_stock"));
    int curRefurb = toInt(prod.get("refurb_stock"));
    int nextSellable = Math.max(0, curSellable + deltaSellable);
    int nextRefurb = Math.max(0, curRefurb + deltaRefurb);
    int curVersion = toInt(prod.get("version"));

    List<ProductVariant> variants = parseJson(prod.get("variants"), new TypeReference<>() {}, new ArrayList<>());
    if (!variants.isEmpty() && deltaSellable != 0) {
      ProductVariant first = variants.getFirst();
      first.stock = Math.max(0, first.stock + deltaSellable);
    }
    String nextVariantsJson = variants.isEmpty() ? null : writeJson(variants);
    jdbc.update(
        "UPDATE products SET sellable_stock = ?, refurb_stock = ?, variants = ?, version = ? WHERE id = ?",
        nextSellable, nextRefurb, nextVariantsJson, curVersion + 1, productId
    );
    return getShopProducts().stream().filter(p -> p.id.equals(productId)).findFirst().orElse(null);
  }

  @Transactional
  public ShopProduct createAdminProduct(
      String sku, String name, String brand, String category,
      double price, double mrp, int stock, int returnWindowDays, boolean isReturnable,
      String imageUrl, String description
  ) {
    String id = "prod-" + UUID.randomUUID().toString().substring(0, 8);
    String cleanSku = sku.toUpperCase(Locale.ROOT).trim();
    String finalImg = (imageUrl == null || imageUrl.isBlank()) ? "/images/prod_smartwatch.jpg" : imageUrl.trim();
    List<ProductSpec> specs = List.of(
        spec("Brand", brand),
        spec("Warranty", "1 Year Manufacturer Warranty"),
        spec("Return Window", isReturnable ? returnWindowDays + " Days AI Return" : "Final Sale")
    );
    List<ProductVariant> variants = List.of(
        variant("var-" + UUID.randomUUID().toString().substring(0, 6), "Standard Edition", "Default", "#0F172A", price, mrp, stock, finalImg)
    );
    jdbc.update(
        """
        INSERT INTO products (
          id, sku, name, brand, category, price, mrp, sellable_stock, refurb_stock, scrap_count,
          return_window_days, is_returnable, reference_image_url, description, specs, variants, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, 1)
        """,
        id, cleanSku, name, brand, category, price, mrp, stock, returnWindowDays,
        isReturnable ? 1 : 0, finalImg, description, writeJson(specs), writeJson(variants)
    );
    return getShopProducts().stream().filter(p -> p.id.equals(id)).findFirst().orElse(null);
  }

  private static String toIsoString(Object ts) {
    if (ts == null) return Instant.now().toString();
    if (ts instanceof Timestamp t) return t.toInstant().toString();
    return String.valueOf(ts);
  }
}
