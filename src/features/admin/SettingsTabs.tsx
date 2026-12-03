import { LuBadgePercent as Percent, LuCalendarHeart as CalendarHeart, LuSettings2 as Settings } from 'react-icons/lu'
import { SectionTabs } from '@/components/ui/SectionTabs'
import { useCan } from '@/stores/auth'

/** Configuración: los datos de la tienda, las temporadas y las promociones. Sin acceso a Configuración no se muestran. */
export function SettingsTabs() {
  const canSettings = useCan('ajustes.gestionar')
  const canSeasons = useCan('temporadas.gestionar')
  const canDiscounts = useCan('descuentos.gestionar')
  if (!canSettings) return null
  return (
    <SectionTabs
      label="Configuración"
      tabs={[
        { to: '/configuracion', label: 'General', Icon: Settings },
        ...(canSeasons ? [{ to: '/temporadas', label: 'Temporadas', Icon: CalendarHeart }] : []),
        ...(canDiscounts ? [{ to: '/descuentos', label: 'Promociones', Icon: Percent }] : []),
      ]}
    />
  )
}
