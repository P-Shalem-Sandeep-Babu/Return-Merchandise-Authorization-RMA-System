-- ============================================================================
-- IntelliReturn Enterprise RMA System — MySQL 8.0+ Schema
-- Database: intellireturn_rma
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `intellireturn_rma`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `intellireturn_rma`;

CREATE TABLE IF NOT EXISTS `users` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `full_name` VARCHAR(120) NOT NULL,
  `email` VARCHAR(190) NOT NULL UNIQUE,
  `role` ENUM('CUSTOMER', 'SUPPORT_AGENT', 'ADMIN', 'WAREHOUSE_OPS') NOT NULL,
  `password_salt` VARCHAR(128) NOT NULL,
  `password_hash` VARCHAR(256) NOT NULL,
  `fraud_risk_score` INT NOT NULL DEFAULT 0,
  `store_credit_balance` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `products` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `sku` VARCHAR(64) NOT NULL UNIQUE,
  `name` VARCHAR(255) NOT NULL,
  `brand` VARCHAR(100) NULL,
  `category` VARCHAR(120) NOT NULL,
  `price` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `mrp` DECIMAL(12, 2) NULL,
  `sellable_stock` INT NOT NULL DEFAULT 0,
  `refurb_stock` INT NOT NULL DEFAULT 0,
  `scrap_count` INT NOT NULL DEFAULT 0,
  `return_window_days` INT NOT NULL DEFAULT 30,
  `is_returnable` TINYINT(1) NOT NULL DEFAULT 1,
  `reference_image_url` VARCHAR(500) NULL,
  `description` TEXT NULL,
  `specs` JSON NULL,
  `variants` JSON NULL,
  `version` INT NOT NULL DEFAULT 1,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `orders` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `order_number` VARCHAR(64) NOT NULL UNIQUE,
  `customer_id` VARCHAR(64) NOT NULL,
  `delivered_date` DATE NOT NULL,
  `total_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `status` ENUM('PLACED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'PARTIALLY_RETURNED', 'RETURNED') NOT NULL DEFAULT 'DELIVERED',
  `tracking_number` VARCHAR(64) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_orders_customer_id` (`customer_id`),
  CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `order_items` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `order_id` VARCHAR(64) NOT NULL,
  `product_id` VARCHAR(64) NOT NULL,
  `product_name` VARCHAR(255) NOT NULL,
  `sku` VARCHAR(64) NOT NULL,
  `category` VARCHAR(120) NOT NULL,
  `unit_price` DECIMAL(12, 2) NOT NULL,
  `quantity_purchased` INT NOT NULL,
  `quantity_returned` INT NOT NULL DEFAULT 0,
  `is_returnable` TINYINT(1) NOT NULL DEFAULT 1,
  `return_window_days` INT NOT NULL DEFAULT 30,
  `reference_image_url` VARCHAR(500) NULL,
  `variant_id` VARCHAR(80) NULL,
  `variant_name` VARCHAR(160) NULL,
  INDEX `idx_order_items_order_id` (`order_id`),
  CONSTRAINT `fk_order_items_order` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_order_items_product` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `rma_requests` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `rma_code` VARCHAR(40) NOT NULL UNIQUE,
  `order_id` VARCHAR(64) NOT NULL,
  `order_number` VARCHAR(64) NOT NULL,
  `order_item_id` VARCHAR(64) NOT NULL,
  `customer_id` VARCHAR(64) NOT NULL,
  `customer_name` VARCHAR(120) NOT NULL,
  `customer_email` VARCHAR(190) NOT NULL,
  `product_id` VARCHAR(64) NOT NULL,
  `product_name` VARCHAR(255) NOT NULL,
  `sku` VARCHAR(64) NOT NULL,
  `category` VARCHAR(120) NOT NULL,
  `quantity` INT NOT NULL,
  `unit_price` DECIMAL(12, 2) NOT NULL,
  `refund_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `restocking_fee` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `status` ENUM(
    'REQUESTED',
    'PENDING_REVIEW',
    'AI_AUTO_APPROVED',
    'APPROVED',
    'REJECTED',
    'IN_TRANSIT',
    'RECEIVED',
    'INSPECTED',
    'RESOLVED'
  ) NOT NULL,
  `reason_code` ENUM(
    'DAMAGED_IN_TRANSIT',
    'DEFECTIVE',
    'WRONG_ITEM',
    'NOT_AS_DESCRIBED',
    'CHANGED_MIND'
  ) NOT NULL,
  `customer_notes` TEXT NOT NULL,
  `proof_image_url` VARCHAR(500) NULL,
  `reference_image_url` VARCHAR(500) NULL,
  `variant_name` VARCHAR(160) NULL,
  `exchange_variant` VARCHAR(160) NULL,
  `tracking_number` VARCHAR(100) NOT NULL DEFAULT 'N/A',
  `ai_recommended_action` ENUM('AUTO_APPROVE', 'APPROVE_WITH_FEE', 'ESCALATE_HUMAN', 'REJECT') NOT NULL,
  `ai_reasoning_summary` TEXT NOT NULL,
  `vision_damage_detected` TINYINT(1) NOT NULL DEFAULT 0,
  `vision_confidence_score` DOUBLE NOT NULL DEFAULT 0,
  `vision_findings` TEXT NOT NULL,
  `fraud_risk_score` INT NOT NULL DEFAULT 0,
  `fraud_signals` JSON NULL,
  `store_credit_credited` TINYINT(1) NOT NULL DEFAULT 0,
  `cited_policy_clauses` JSON NOT NULL,
  `resolution_type` ENUM('FULL_REFUND', 'PARTIAL_REFUND', 'REPLACEMENT', 'STORE_CREDIT') NOT NULL,
  `warehouse_inspection` JSON NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX `idx_rma_customer_id` (`customer_id`),
  INDEX `idx_rma_status` (`status`),
  CONSTRAINT `fk_rma_order` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`),
  CONSTRAINT `fk_rma_order_item` FOREIGN KEY (`order_item_id`) REFERENCES `order_items`(`id`),
  CONSTRAINT `fk_rma_customer` FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`),
  CONSTRAINT `fk_rma_product` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `rma_audit_logs` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `rma_id` VARCHAR(64) NOT NULL,
  `from_status` VARCHAR(40) NULL,
  `to_status` VARCHAR(40) NOT NULL,
  `actor_type` ENUM('CUSTOMER', 'SYSTEM_AI', 'SUPPORT_AGENT', 'ADMIN', 'WAREHOUSE_OPS') NOT NULL,
  `actor_name` VARCHAR(120) NOT NULL,
  `remarks` TEXT NOT NULL,
  `timestamp` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `idx_audit_rma_id` (`rma_id`),
  CONSTRAINT `fk_audit_rma` FOREIGN KEY (`rma_id`) REFERENCES `rma_requests`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
  INDEX `idx_user_addresses_user_id` (`user_id`),
  CONSTRAINT `fk_user_addresses_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_notifications` (
  `id` VARCHAR(64) NOT NULL PRIMARY KEY,
  `user_id` VARCHAR(64) NOT NULL,
  `title` VARCHAR(160) NOT NULL,
  `message` VARCHAR(400) NOT NULL,
  `category` VARCHAR(40) NOT NULL DEFAULT 'INFO',
  `target_tab` VARCHAR(40) NULL,
  `is_read` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_user_notif_user_id` (`user_id`),
  CONSTRAINT `fk_user_notif_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
