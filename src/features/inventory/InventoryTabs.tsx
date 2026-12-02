import { LuBoxes as Boxes, LuShapes as Shapes } from 'react-icons/lu'
import { SectionTabs } from '@/components/ui/SectionTabs'
import { useCan } from '@/stores/auth'

/** Inventario: los productos y sus categorías en una sola sección del menú. */
export function InventoryTabs() {
  const canProducts = useCan('inventario.ver')
  const canCategories = useCan('categorias.ver')
  if (!canProducts || !canCategories) return null
  return (
    <SectionTabs
      label="Inventario"
      tabs={[
        { to: '/', label: 'Productos', Icon: Boxes },
        { to: '/categorias', label: 'Categorías', Icon: Shapes },
      ]}
    />
  )
}
