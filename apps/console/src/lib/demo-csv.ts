// Browser-safe CSV parsing, using the same templates and aliases as the API importer.
export type ImportKind = 'products' | 'batches' | 'sales' | 'prices' | 'combined';
export type Row = Record<string, string | number | null>;

export const TEMPLATES: Record<
  ImportKind,
  { columns: string[]; required: string[]; example: Row; help: Record<string, string> }
> = {
  products: {
    columns: [
      'group_code',
      'group_name',
      'brand',
      'category',
      'product_name',
      'full_name',
      'variant',
      'sku',
      'barcode',
      'size_value',
      'size_unit',
      'purchase_price',
      'cost_price',
      'selling_price',
      'shelf_life_days',
      'image_url',
    ],
    required: ['group_code', 'product_name', 'sku', 'selling_price'],
    example: {
      group_code: 'SIRAB',
      group_name: 'Sirab su',
      brand: 'Sirab',
      category: 'İçkilər',
      product_name: 'Sirab su',
      full_name: 'Sirab qazsız su 1.5 L',
      variant: 'Qazsız',
      sku: 'SR-STILL-15',
      barcode: '2000000050003',
      size_value: 1.5,
      size_unit: 'l',
      purchase_price: '0.40',
      cost_price: '0.45',
      selling_price: '0.80',
      shelf_life_days: 365,
      image_url: '',
    },
    help: {
      barcode: 'EAN-13/EAN-8 (check digit verified); several separated by |',
      size_unit: 'ml, l, g, kg, pcs',
      purchase_price: 'AZN, e.g. 1.25 or 1,25',
      image_url:
        'Optional: https link to a product photo (shown in the console and in the discount journal). Empty keeps the current photo',
    },
  },
  combined: {
    columns: [
      'group_code',
      'group_name',
      'brand',
      'category',
      'product_name',
      'full_name',
      'sku',
      'barcode',
      'purchase_price',
      'cost_price',
      'selling_price',
      'image_url',
      'branch_code',
      'lot_number',
      'manufactured_on',
      'expires_on',
      'quantity',
    ],
    required: [
      'group_code',
      'product_name',
      'sku',
      'selling_price',
      'branch_code',
      'lot_number',
      'expires_on',
      'quantity',
    ],
    example: {
      group_code: 'MILK',
      group_name: 'Süd məhsulları',
      category: 'Süd',
      product_name: 'Süd 1 L',
      sku: 'EXAMPLE-MILK-1',
      purchase_price: '1.00',
      cost_price: '1.00',
      selling_price: '2.20',
      branch_code: 'NRM',
      lot_number: 'LOT-001',
      expires_on: '2027-01-02',
      quantity: 50,
    },
    help: {
      quantity: 'Counted quantity on hand; use the batches template for reductions',
      expires_on: 'YYYY-MM-DD or DD.MM.YYYY',
      cost_price: 'Positive cost or purchase price required for discount calculation',
      branch_code: 'Use an existing branch code or select a branch on upload',
    },
  },
  batches: {
    columns: [
      'branch_code',
      'sku',
      'barcode',
      'lot_number',
      'serial_number',
      'manufactured_on',
      'expires_on',
      'quantity',
      'purchase_price',
    ],
    required: ['branch_code', 'lot_number', 'expires_on', 'quantity'],
    example: {
      branch_code: 'NRM',
      sku: 'SR-STILL-15',
      barcode: '',
      lot_number: 'L2412-07',
      serial_number: '',
      manufactured_on: '2026-10-01',
      expires_on: '2027-03-01',
      quantity: 120,
      purchase_price: '1.10',
    },
    help: {
      sku: 'sku or barcode is required',
      quantity:
        'Counted quantity on hand. Lower than the system → adjustment (goes through the suspicious-removal check)',
      expires_on: 'YYYY-MM-DD or DD.MM.YYYY',
    },
  },
  sales: {
    columns: [
      'branch_code',
      'sku',
      'barcode',
      'sold_on',
      'quantity',
      'unit_price',
      'discount',
      'unit_cost',
    ],
    required: ['branch_code', 'sold_on', 'quantity', 'unit_price'],
    example: {
      branch_code: 'NRM',
      sku: 'SR-STILL-15',
      barcode: '',
      sold_on: '2026-12-01',
      quantity: 24,
      unit_price: '1.80',
      discount: '0',
      unit_cost: '',
    },
    help: {
      quantity: 'Daily units sold (history for forecasting; stock is not changed)',
      discount: 'Total discount given that day, AZN',
      unit_cost:
        'Optional: cost price per unit that day, AZN (empty = current cost). Uploading the same branch, product and day again replaces it',
    },
  },
  prices: {
    columns: ['sku', 'barcode', 'branch_code', 'price', 'valid_from'],
    required: ['price', 'valid_from'],
    example: {
      sku: 'SR-STILL-15',
      barcode: '',
      branch_code: '',
      price: '0.85',
      valid_from: '2026-10-01',
    },
    help: {
      sku: 'sku or barcode is required',
      branch_code: 'Empty = price for every branch',
      price: 'Shelf price in AZN from that date on',
      valid_from:
        'YYYY-MM-DD; past dates build the price history, the newest date becomes the current price',
    },
  },
};

const normKey = (k: string) =>
  k
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

export function parseCsv(text: string): Row[] {
  const clean = text.replace(/^\uFEFF/, '');
  const first = clean.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const table = splitCsv(clean, sep);
  if (table.length === 0) return [];
  const header = table[0].map(normKey);
  return table
    .slice(1)
    .filter((cells) => cells.some((x) => x.trim() !== ''))
    .map((cells) =>
      Object.fromEntries(
        header.map((h, i) => [
          h,
          cells[i] === undefined || cells[i].trim() === '' ? null : cells[i].trim(),
        ]),
      ),
    );
}

function splitCsv(text: string, sep = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function toIsoDate(v: string | number | null): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d{5}$/.test(String(v))) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(v) * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

export function normalizeImportColumns(row: Row, kind: ImportKind): Row {
  const clean = (key: string) =>
    key
      .toLocaleLowerCase('az')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ı/g, 'i')
      .replace(/ə/g, 'e')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
  const aliases: Record<string, string[]> = {
    group_code: ['group', 'group_id', 'qrup_kodu', 'qrup', 'grup_kodu'],
    group_name: ['qrup_adi', 'grup_adi'],
    product_name: ['product', 'name', 'mehsul', 'mehsul_adi', 'mehsulun_adi', 'urun', 'urun_adi'],
    full_name: ['full_product_name', 'tam_ad'],
    sku: ['product_code', 'item_code', 'product_sku', 'mehsul_kodu', 'urun_kodu', 'kod'],
    barcode: ['bar_code', 'barkod', 'ean'],
    category: ['kateqoriya', 'kategori'],
    brand: ['marka', 'brend'],
    purchase_price: ['buy_price', 'alis_qiymeti', 'alis_fiyati'],
    cost_price: ['cost', 'unit_cost', 'maya_deyeri', 'maya_qiymeti', 'maliyet', 'maliyet_fiyati'],
    selling_price: [
      'sale_price',
      'unit_price',
      'price',
      'satis_qiymeti',
      'satis_fiyati',
      'qiymet',
      'fiyat',
    ],
    branch_code: ['branch', 'filial', 'filial_kodu', 'sube_kodu'],
    lot_number: ['lot', 'batch', 'batch_number', 'partiya', 'partiya_nomresi', 'parti_no'],
    expires_on: [
      'expiry_date',
      'expiration_date',
      'expiry',
      'expires',
      'son_istifade_tarixi',
      'bitme_tarixi',
      'yararliliq_muddeti',
      'son_istifade',
      'son_kullanma_tarihi',
      'skt',
    ],
    manufactured_on: ['manufacture_date', 'production_date', 'istehsal_tarixi', 'uretim_tarihi'],
    quantity: ['qty', 'stock', 'stock_quantity', 'stok', 'stok_miqdari', 'miqdar', 'adet'],
    sold_on: ['sale_date', 'satis_tarixi'],
    valid_from: ['effective_date', 'tarix'],
    unit_price: ['sale_price', 'selling_price', 'price', 'satis_qiymeti'],
    price: ['selling_price', 'sale_price', 'qiymet', 'fiyat'],
  };
  const lookup = new Map(Object.entries(row).map(([k, v]) => [clean(k), v]));
  const result = { ...row };
  for (const col of TEMPLATES[kind].columns) {
    if (result[col] !== undefined && result[col] !== null && result[col] !== '') continue;
    for (const alias of [col, ...(aliases[col] ?? [])]) {
      const v = lookup.get(clean(alias));
      if (v !== undefined && v !== null && v !== '') {
        result[col] = v;
        break;
      }
    }
  }
  return result;
}
