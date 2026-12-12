import type { ProductVariant, ShopProduct } from './rmaEngine';

function seqImages(baseFolder: string, count: number): string[] {
  const list: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    list.push(`/${baseFolder}/${i}.jpg`);
  }
  return list;
}

export interface SeedCatalogProduct extends ShopProduct {
  refurbStock: number;
  scrapCount: number;
}

export const ASSET_CATALOG_PRODUCTS: SeedCatalogProduct[] = [
  {
    id: 'prod-mbp-2026',
    sku: 'SKU-MBP-2026',
    name: 'Apple 2026 MacBook Pro 14" (M5 Pro)',
    brand: 'Apple',
    category: 'Laptops',
    price: 169900,
    mrp: 179900,
    sellableStock: 18,
    refurbStock: 1,
    scrapCount: 0,
    returnWindowDays: 15,
    isReturnable: true,
    referenceImageUrl: '/assets/Apple 2026 MacBook Pro Laptop/Space Black/1.jpg',
    description:
      '14.2-inch Liquid Retina XDR display with ProMotion 120Hz, M5 Pro 12-core CPU, 18-core GPU, and up to 22 hours of battery life.',
    specs: [
      { label: 'Processor', value: 'Apple M5 Pro (12-Core CPU / 18-Core GPU)' },
      { label: 'Display', value: '14.2" Liquid Retina XDR, 120Hz ProMotion' },
      { label: 'Memory & Storage', value: '24GB Unified RAM · 512GB / 1TB NVMe SSD' },
      { label: 'Ports & Audio', value: '3× Thunderbolt 5, HDMI, SDXC, MagSafe 3' },
      { label: 'Warranty', value: '1 Year AppleCare Hardware Coverage' },
    ],
    variants: [
      {
        id: 'var-mbp-space-black',
        name: 'Space Black',
        storage: '24GB / 1TB SSD',
        colorHex: '#1F2937',
        price: 189900,
        stock: 9,
        images: seqImages('assets/Apple 2026 MacBook Pro Laptop/Space Black', 6),
      },
      {
        id: 'var-mbp-silver',
        name: 'Silver',
        storage: '24GB / 512GB SSD',
        colorHex: '#E5E7EB',
        price: 169900,
        stock: 9,
        images: seqImages('assets/Apple 2026 MacBook Pro Laptop/Silver', 6),
      },
    ],
  },
  {
    id: 'prod-asus-vivo16',
    sku: 'SKU-ASUS-V16',
    name: 'ASUS Vivobook 16 (Core Ultra 7 · 16" FHD+)',
    brand: 'ASUS',
    category: 'Laptops',
    price: 68990,
    mrp: 84990,
    sellableStock: 26,
    refurbStock: 2,
    scrapCount: 0,
    returnWindowDays: 15,
    isReturnable: true,
    referenceImageUrl: '/assets/ASUS Vivobook 16/1.jpg',
    description:
      'Ultra-slim 16-inch 16:10 productivity laptop with 180-degree lay-flat hinge, Intel Core Ultra 7 processor, and military-grade MIL-STD-810H durability.',
    specs: [
      { label: 'Processor', value: 'Intel Core Ultra 7 155H (16 Cores)' },
      { label: 'Display', value: '16.0" WUXGA (1920×1200) Anti-Glare IPS' },
      { label: 'Memory & Storage', value: '16GB DDR5 · 512GB PCIe 4.0 SSD' },
      { label: 'Weight', value: '1.88 kg · 180° Lay-Flat ErgoLift Hinge' },
      { label: 'Warranty', value: '1 Year Onsite Warranty' },
    ],
    variants: [
      {
        id: 'var-vivo16-512',
        name: 'Indie Black',
        storage: '16GB / 512GB SSD',
        colorHex: '#27272A',
        price: 68990,
        stock: 16,
        images: seqImages('assets/ASUS Vivobook 16', 9),
      },
      {
        id: 'var-vivo16-1tb',
        name: 'Cool Silver',
        storage: '16GB / 1TB SSD',
        colorHex: '#CBD5E1',
        price: 74990,
        stock: 10,
        images: seqImages('assets/ASUS Vivobook 16', 9),
      },
    ],
  },
  {
    id: 'prod-zfold8-ultra',
    sku: 'SKU-SAM-ZF8U',
    name: 'Samsung Galaxy Z Fold8 Ultra 5G',
    brand: 'Samsung',
    category: 'Smartphones',
    price: 154999,
    mrp: 169999,
    sellableStock: 16,
    refurbStock: 1,
    scrapCount: 0,
    returnWindowDays: 15,
    isReturnable: true,
    referenceImageUrl: '/assets/Samsung Galaxy Z Fold8 Ultra/Violet Shadow/1.jpg',
    description:
      'Flagship titanium foldable with 7.8-inch Dynamic AMOLED 2X inner canvas, 200MP ProVisual triple camera, and integrated Galaxy AI productivity suite.',
    specs: [
      { label: 'Main Display', value: '7.8" QXGA+ Dynamic AMOLED 2X (120Hz)' },
      { label: 'Processor', value: 'Snapdragon 8 Elite for Galaxy' },
      { label: 'Camera', value: '200MP Main + 50MP Ultra-Wide + 3x Telephoto' },
      { label: 'Protection', value: 'Armor Titanium Frame · IP48 Water Resistance' },
      { label: 'Warranty', value: '1 Year Samsung Care+' },
    ],
    variants: [
      {
        id: 'var-zfold8-violet',
        name: 'Violet Shadow',
        storage: '16GB / 512GB',
        colorHex: '#6D28D9',
        price: 154999,
        stock: 8,
        images: seqImages('assets/Samsung Galaxy Z Fold8 Ultra/Violet Shadow', 8),
      },
      {
        id: 'var-zfold8-cream',
        name: 'Cream',
        storage: '16GB / 512GB',
        colorHex: '#F3E8D2',
        price: 154999,
        stock: 8,
        images: seqImages('assets/Samsung Galaxy Z Fold8 Ultra/Cream', 8),
      },
    ],
  },
  {
    id: 'prod-iphone-16',
    sku: 'SKU-APL-IP16',
    name: 'Apple iPhone 16 5G',
    brand: 'Apple',
    category: 'Smartphones',
    price: 74900,
    mrp: 79900,
    sellableStock: 30,
    refurbStock: 2,
    scrapCount: 0,
    returnWindowDays: 15,
    isReturnable: true,
    referenceImageUrl: '/assets/iphone_16/ultramarine/1.jpg',
    description:
      'Powered by the A18 chip with Camera Control, 48MP Fusion camera, aerospace-grade aluminum design, and Ceramic Shield front glass.',
    specs: [
      { label: 'Chipset', value: 'Apple A18 6-Core with 16-Core Neural Engine' },
      { label: 'Display', value: '6.1" Super Retina XDR OLED (2000 nits)' },
      { label: 'Camera', value: '48MP Fusion + 12MP Ultra Wide · Camera Control' },
      { label: 'Connectivity', value: 'USB-C · 5G · Wi-Fi 7 · MagSafe' },
      { label: 'Warranty', value: '1 Year Apple Manufacturer Warranty' },
    ],
    variants: [
      {
        id: 'var-ip16-ultramarine',
        name: 'Ultramarine',
        storage: '128GB',
        colorHex: '#3B5BDB',
        price: 74900,
        stock: 15,
        images: seqImages('assets/iphone_16/ultramarine', 6),
      },
      {
        id: 'var-ip16-black',
        name: 'Black',
        storage: '256GB',
        colorHex: '#18181B',
        price: 84900,
        stock: 15,
        images: seqImages('assets/iphone_16/black', 6),
      },
    ],
  },
  {
    id: 'prod-iphone-16-plus',
    sku: 'SKU-APL-IP16P',
    name: 'Apple iPhone 16 Plus 5G',
    brand: 'Apple',
    category: 'Smartphones',
    price: 84900,
    mrp: 89900,
    sellableStock: 24,
    refurbStock: 1,
    scrapCount: 0,
    returnWindowDays: 15,
    isReturnable: true,
    referenceImageUrl: '/assets/iphone_16_plus/teal/1.jpg',
    description:
      'Expansive 6.7-inch Super Retina XDR display with all-day battery boost, A18 silicon, Spatial Photo capture, and Action Button.',
    specs: [
      { label: 'Chipset', value: 'Apple A18 Bionic · Hardware Ray Tracing' },
      { label: 'Display', value: '6.7" Super Retina XDR OLED' },
      { label: 'Battery', value: 'Up to 27 hours video playback' },
      { label: 'Durability', value: 'IP68 Water & Dust Resistant · Ceramic Shield' },
      { label: 'Warranty', value: '1 Year Apple Manufacturer Warranty' },
    ],
    variants: [
      {
        id: 'var-ip16p-teal',
        name: 'Teal',
        storage: '128GB',
        colorHex: '#0D9488',
        price: 84900,
        stock: 12,
        images: seqImages('assets/iphone_16_plus/teal', 6),
      },
      {
        id: 'var-ip16p-white',
        name: 'White',
        storage: '256GB',
        colorHex: '#F3F4F6',
        price: 94900,
        stock: 12,
        images: seqImages('assets/iphone_16_plus/white', 6),
      },
    ],
  },
  {
    id: 'prod-oneplus-15r',
    sku: 'SKU-OP-15R',
    name: 'OnePlus 15R 5G (120W SuperVOOC)',
    brand: 'OnePlus',
    category: 'Smartphones',
    price: 42999,
    mrp: 47999,
    sellableStock: 36,
    refurbStock: 2,
    scrapCount: 0,
    returnWindowDays: 15,
    isReturnable: true,
    referenceImageUrl: '/assets/OnePlus 15R/Electric Violet/1.jpg',
    description:
      '1.5K 120Hz ProXDR AMOLED display, 6000mAh Glacier Battery with 120W SuperVOOC fast charge, and Sony IMX890 OIS triple camera.',
    specs: [
      { label: 'Processor', value: 'Snapdragon 8 Gen Series · Cryo-Velocity VC' },
      { label: 'Display', value: '6.78" 1.5K LTPO AMOLED (120Hz · 4500 nits)' },
      { label: 'Battery & Charge', value: '6000mAh · 120W SuperVOOC (0-100% in 26m)' },
      { label: 'Camera', value: '50MP Sony OIS Main + 8MP Ultra-Wide' },
      { label: 'Warranty', value: '1 Year OnePlus India Warranty' },
    ],
    variants: [
      {
        id: 'var-op15r-violet',
        name: 'Electric Violet',
        storage: '12GB / 256GB',
        colorHex: '#7C3AED',
        price: 42999,
        stock: 12,
        images: seqImages('assets/OnePlus 15R/Electric Violet', 11),
      },
      {
        id: 'var-op15r-mint',
        name: 'Mint Breeze',
        storage: '12GB / 256GB',
        colorHex: '#34D399',
        price: 42999,
        stock: 12,
        images: seqImages('assets/OnePlus 15R/Mint Breeze', 11),
      },
      {
        id: 'var-op15r-charcoal',
        name: 'Charcoal Black',
        storage: '16GB / 512GB',
        colorHex: '#27272A',
        price: 47999,
        stock: 12,
        images: seqImages('assets/OnePlus 15R/Charcoal Black', 11),
      },
    ],
  },
];

export function defaultVariantsForBasicProduct(product: {
  id: string;
  name: string;
  price: number;
  sellableStock: number;
  referenceImageUrl: string | null;
}): ProductVariant[] {
  return [
    {
      id: `${product.id}-std`,
      name: 'Standard Edition',
      storage: 'Retail Box',
      colorHex: '#1F2937',
      price: product.price,
      stock: product.sellableStock,
      images: product.referenceImageUrl ? [product.referenceImageUrl] : [],
    },
  ];
}
