// Carga las fotos de ejemplo (Wikimedia Commons, licencias libres) a los juguetes que todavía no tienen foto.
// Uso (PowerShell):  $env:DT_USER='usuario'; $env:DT_PASS='contraseña'; node supabase/cargar-fotos-ejemplo.mjs
// Entra como un usuario normal de la tienda: no usa ni necesita la clave secreta de Supabase.
import fs from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(
  fs
    .readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const { DT_USER, DT_PASS } = process.env
if (!DT_USER || !DT_PASS) throw new Error('Faltan DT_USER y DT_PASS (usuario y contraseña de la tienda) como variables de entorno.')

/** Igual que src/services/supabase.ts: el usuario de la tienda se convierte en un correo interno. */
const emailFor = (u) => `u${Array.from(new TextEncoder().encode(u.normalize('NFC').trim().toLocaleLowerCase('es')), (b) => b.toString(16).padStart(2, '0')).join('')}@usuarios.dragotoy.app`

const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } })
const { error: authErr } = await sb.auth.signInWithPassword({ email: emailFor(DT_USER), password: DT_PASS })
if (authErr) throw new Error('No se pudo ingresar: ' + authErr.message)
const login = await sb.rpc('register_login')
if (login.error || login.data?.rejected) throw new Error('La cuenta no está habilitada: ' + (login.error?.message ?? login.data.message))

const picks = JSON.parse(fs.readFileSync(new URL('./fotos-ejemplo.json', import.meta.url), 'utf8'))
const { data: products, error } = await sb.rpc('list_products')
if (error) throw new Error(error.message)

let added = 0
for (const p of products) {
  const pick = picks[p.name]
  if (!pick) continue
  if (p.photos?.length) {
    console.log('ya tiene foto:', p.name)
    continue
  }
  const res = await sb.rpc('product_add_photo', { p_id: p.id, p_url: pick.url })
  if (res.error) console.log('ERROR', p.name, res.error.message)
  else (added++, console.log('foto agregada:', p.name))
}
console.log(`Listo: ${added} fotos nuevas. Juguetes sin foto elegida: ${products.filter((p) => !picks[p.name]).map((p) => p.name).join(', ') || 'ninguno'}`)
await sb.auth.signOut()
