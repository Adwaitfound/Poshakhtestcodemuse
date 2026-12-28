import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const SHARED = {
  './CustomerAppSource': '../../src/components/fc/CustomerAppSource.tsx',
  './CustomerAppQuotePanel': '../../src/components/fc/CustomerAppQuotePanel.tsx',
  './FCPrices': '../../src/components/fc/FCPrices.tsx',
  '@/lib/order-currency': '../../src/lib/order-currency.ts',
  './order-currency': '../../src/lib/order-currency.ts',
  './OrderGlance': '../../src/components/fc/OrderGlance.tsx',
  '@/lib/new-order-alerts': '../../src/lib/new-order-alerts.ts',
  './fc/NewOrderToasts': '../../src/components/fc/NewOrderToasts.tsx',
  '@/lib/offline-service-prices': '../../src/lib/offline-service-prices.ts',
  './measurement-book': '../../src/lib/measurement-book.ts',
  '@/lib/measurement-book': '../../src/lib/measurement-book.ts',
  '@/lib/drawing-copy-print': '../../src/lib/drawing-copy-print.ts',
  '@/lib/offline-maintenance': '../../src/lib/offline-maintenance.ts',
  '@/components/OfflineMaintenance': '../../src/components/OfflineMaintenance.tsx',
  './OfflineMaintenance': '../../src/components/OfflineMaintenance.tsx',
  '@/lib/offline-customer-id': '../../src/lib/offline-customer-id.ts',
  '@/lib/garment-measurements': '../../src/lib/garment-measurements.ts',
  '@/lib/offline-discounts': '../../src/lib/offline-discounts.ts',
  '../_server/checkout-draft': '../../src/app/api/fc/_server/checkout-draft.ts',
  '@/lib/unified-checkout': '../../src/lib/unified-checkout.ts',
  './offline-colour-stock': '../../src/lib/offline-colour-stock.ts',
  '../_server/tailoring-order': '../../src/app/api/fc/_server/tailoring-order.ts',
  './ProfitFinance': '../../src/components/fc/ProfitFinance.tsx',
  '@/lib/offline-profit': '../../src/lib/offline-profit.ts',
  '@/lib/offline-payment-finance': '../../src/lib/offline-payment-finance.ts',
  '@/lib/split-payment': '../../src/lib/split-payment.ts',
  './PaymentFinance': '../../src/components/fc/PaymentFinance.tsx',
  './TeamPanels': '../../src/components/fc/TeamPanels.tsx',
  '../InvoicePicker': '../../src/components/InvoicePicker.tsx',
  '@/lib/read-polling': '../../src/lib/read-polling.ts',
  '../PhysicalLabelsModal': '../../src/components/PhysicalLabelsModal.tsx',
  '@/lib/label-pricing': '../../src/lib/label-pricing.ts',
  '@/lib/branch-catalogue': '../../src/lib/branch-catalogue.ts',
  '@/lib/offline-customer-names': '../../src/lib/offline-customer-names.ts',
  '@/lib/offline-bill': '../../src/lib/offline-bill.ts',
  './label-pricing': '../../src/lib/label-pricing.ts',
  '@/lib/stock-transfer': '../../src/lib/stock-transfer.ts',
  '@/lib/fabric-labels': '../../src/lib/fabric-labels.ts',
  '@/lib/browser-document-output': '../../src/lib/browser-document-output.ts',
  './CheckoutHelp': '../../src/components/fc/CheckoutHelp.tsx',
  './PurchasedMaterialPicker': '../../src/components/fc/PurchasedMaterialPicker.tsx',
  './MaterialPhoto': '../../src/components/fc/MaterialPhoto.tsx',
  '../readymade/QCPhotoCapture': '../../src/components/readymade/QCPhotoCapture.tsx',
  './MeasurementDrawing': '../../src/components/fc/MeasurementDrawing.tsx',
  '@/lib/customer-tailoring': '../../src/lib/customer-tailoring.ts',
  './customer-tailoring': '../../src/lib/customer-tailoring.ts',
  './offline-order-dates': '../../src/lib/offline-order-dates.ts',
  '@/lib/tailor-payouts': '../../src/lib/tailor-payouts.ts',
  './TailorOrderFinance': '../../src/components/fc/TailorOrderFinance.tsx',
  '@/lib/tailor-list': '../../src/lib/tailor-list.ts',
  './TailorPayouts': '../../src/components/fc/TailorPayouts.tsx',
  '@/lib/create-uuid': '../../src/lib/create-uuid.ts',
  '@/lib/product-categories': '../../src/lib/product-categories.ts',
  '@/lib/product-type-sync': '../../src/lib/product-type-sync.ts',
  './supabase': '../../src/lib/supabase.ts',
  '@/lib/offline-order-dates': '../../src/lib/offline-order-dates.ts',
  '@/lib/team-auth': '../../src/lib/team-auth.ts',
  '@/lib/team-access': '../../src/lib/team-access.ts',
  './team-access': '../../src/lib/team-access.ts',
  '@/lib/operations-data': '../../src/lib/operations-data.ts',
  '@/lib/shared-customer-identity': '../../src/lib/shared-customer-identity.ts',
  './operations-data': '../../src/lib/operations-data.ts',
  '@/lib/utils': '../../src/lib/utils.ts',
  '@/lib/stock-receipt': '../../src/lib/stock-receipt.ts',
  '@/lib/stitching-quality': '../../src/lib/stitching-quality.ts',
  '@/lib/catalogue-photo-storage': '../../src/lib/catalogue-photo-storage.ts',
  '@/lib/online-sku': '../../src/lib/online-sku.ts',
  '@/lib/barcode-identity': '../../src/lib/barcode-identity.ts',
  '@/lib/inventory-location': '../../src/lib/inventory-location.ts',
  './create-uuid': '../../src/lib/create-uuid.ts',
  './tailor-slip': '../../src/lib/tailor-slip.ts',
  '@/lib/tailor-slip': '../../src/lib/tailor-slip.ts',
  '@/lib/stock-insights': '../../src/lib/stock-insights.ts',
  './TailorSlipScanner': '../../src/components/fc/TailorSlipScanner.tsx',
  '@/components/ScanCapture': '../../src/components/ScanCapture.tsx',
  '@/lib/scanner-camera': '../../src/lib/scanner-camera.ts',
}
const cache = new Map()

// Route tests mock their own dependencies; this supplies the real, dependency-free team helpers those routes now import.
const STUBS = {
  // The real provider pulls in Supabase; components only need the signed-in staff name.
  '@/context/AuthProvider': { useStaffName: () => 'Test staff' },
  './CheckoutStockHints': { useCheckoutHints: () => null, OldStockDiscount: () => null, BoughtTogether: () => null },
}

export function appModule(name) {
  if (name in STUBS) return STUBS[name]
  if (!(name in SHARED)) return undefined
  if (cache.has(name)) return cache.get(name)
  const source = readFileSync(new URL(SHARED[name], import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  cache.set(name, module.exports)
  new Function('require', 'module', 'exports', compiled)(dependency => appModule(dependency) || require(dependency), module, module.exports)
  return module.exports
}
