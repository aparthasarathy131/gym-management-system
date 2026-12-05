import { createClient } from '@supabase/supabase-js'

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY
)

export const getPlans = async () => {
  const { data, error } = await supabase.from('gym_plans').select('*').order('price_inr')
  if (error) throw error
  return data
}

export const addMember = async ({ full_name, email, phone }) => {
  const { data, error } = await supabase.from('gym_members').insert({ full_name, email, phone }).select().single()
  if (error) throw error
  return data
}

export const subscribe = async (member_id, plan_id) => {
  const { data: plan } = await supabase.from('gym_plans').select('*').eq('id', plan_id).single()
  const end = new Date()
  end.setDate(end.getDate() + plan.duration_days)
  const { data, error } = await supabase.from('gym_subscriptions').insert({ member_id, plan_id, end_date: end.toISOString().slice(0,10) }).select().single()
  if (error) throw error
  return data
}

export const recordPayment = async ({ subscription_id, member_id, provider, amount_inr, provider_payment_id }) => {
  const { data, error } = await supabase.from('gym_payments').insert({ subscription_id, member_id, provider, amount_inr, provider_payment_id, status: 'captured', paid_at: new Date().toISOString() }).select().single()
  if (error) throw error
  return data
}
