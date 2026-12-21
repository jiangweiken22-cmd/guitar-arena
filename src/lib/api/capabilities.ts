import { apiFetch } from './client'

export type Capabilities = {
  registrationEnabled?: boolean
  selfRegistrationEnabled?: boolean
  defaultDailyGoalMinutes?: number
}

export function fetchCapabilities(): Promise<Capabilities> {
  return apiFetch<Capabilities>('/capabilities')
}
