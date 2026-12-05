# Gym Management System x Supabase

Project: reelkaro (rxnmzicurxfhpxdnrkbs) - ap-south-1
URL: https://rxnmzicurxfhpxdnrkbs.supabase.co

## Tables
- gym_members(id, full_name, email unique, phone, status, joined_at)
- gym_plans(id, name unique, price_inr, duration_days) - Monthly 1500/30, Quarterly 4000/90, Yearly 12000/365
- gym_subscriptions(id, member_id -> gym_members, plan_id -> gym_plans, start_date, end_date, status)
- gym_payments(id, subscription_id, member_id, provider paypal|razorpay, amount_inr, currency INR, provider_payment_id, status, paid_at)

## Env (frontend - Vite)
VITE_SUPABASE_URL=https://rxnmzicurxfhpxdnrkbs.supabase.co
VITE_SUPABASE_ANON_KEY=<your anon key from Supabase dashboard>

Never commit service_role to frontend.

## Install
npm i @supabase/supabase-js

## Use
See src/lib/supabase.js - getPlans(), addMember(), subscribe(), recordPayment()
