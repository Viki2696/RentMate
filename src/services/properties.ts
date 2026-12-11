import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { Property, RecordStatus } from '../lib/types'

export type PropertyInput = Pick<Property, 'name' | 'address' | 'notes'>

export async function listProperties(status: RecordStatus | 'all' = 'active'): Promise<Property[]> {
  let q = supabase.from('properties').select('*').order('name')
  if (status !== 'all') q = q.eq('status', status)
  return unwrap(await q)
}

export async function getProperty(id: string): Promise<Property> {
  return unwrap(await supabase.from('properties').select('*').eq('id', id).single())
}

export async function createProperty(input: PropertyInput): Promise<Property> {
  return unwrap(await supabase.from('properties').insert(input).select().single())
}

export async function updateProperty(id: string, input: Partial<PropertyInput> & { status?: RecordStatus }) {
  return unwrap(await supabase.from('properties').update(input).eq('id', id).select().single())
}
