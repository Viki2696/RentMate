import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { Property, RecordStatus } from '../lib/types'
import { PROPERTY_COLS, withNote, withNotes } from './columns'

export type PropertyInput = Pick<Property, 'name' | 'address' | 'notes'>

export async function listProperties(status: RecordStatus | 'all' = 'active'): Promise<Property[]> {
  let q = supabase.from('properties').select(PROPERTY_COLS).order('name')
  if (status !== 'all') q = q.eq('status', status)
  return withNotes('properties', unwrap(await q) as Omit<Property, 'notes'>[])
}

export async function getProperty(id: string): Promise<Property> {
  return withNote('properties', unwrap(await supabase.from('properties').select(PROPERTY_COLS).eq('id', id).single()) as Omit<Property, 'notes'>)
}

export async function createProperty(input: PropertyInput): Promise<Property> {
  return withNote('properties', unwrap(await supabase.from('properties').insert(input).select(PROPERTY_COLS).single()) as Omit<Property, 'notes'>)
}

export async function updateProperty(id: string, input: Partial<PropertyInput> & { status?: RecordStatus }) {
  return unwrap(await supabase.from('properties').update(input).eq('id', id).select(PROPERTY_COLS).single())
}
