import clsx from 'clsx'
import { usePendingOrders } from '@/stores/orders'

/** Cuántas reservas esperan que el cliente venga a retirar. */
export function OrdersBadge({ className }: { className?: string }) {
  const n = usePendingOrders().length
  if (!n) return null
  return (
    <span className={clsx('num grid h-5 min-w-5 place-items-center rounded-full bg-coral px-1.5 text-2xs font-black text-on-fill', className)} aria-label={`${n} por retirar`}>
      {n}
    </span>
  )
}
