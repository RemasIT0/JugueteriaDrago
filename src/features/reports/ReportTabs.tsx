import { LuChartColumn as Chart, LuReceiptText as Receipt } from 'react-icons/lu'
import { SectionTabs } from '@/components/ui/SectionTabs'
import { useCan } from '@/stores/auth'

/** Reportes: el resumen y los comprobantes (antes «Facturación») en una sola sección. */
export function ReportTabs() {
  const canReports = useCan('reportes.ver')
  const canBilling = useCan('facturacion.ver')
  if (!canReports || !canBilling) return null
  return (
    <SectionTabs
      label="Reportes"
      tabs={[
        { to: '/reportes', label: 'Resumen', Icon: Chart },
        { to: '/facturacion', label: 'Comprobantes', Icon: Receipt },
      ]}
    />
  )
}
