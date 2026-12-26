import {
  type LinkedProgram,
  type ProgramChoice,
  programScope,
} from '../routes/linked'
import { updateRoutes } from '../routes/update-routes'

import { reconnectProgram } from './reconnect'

/**
 * Saves a route of a program and closes what the program has open the old way: without that the
 * new way starts only when the program does.
 */
export const changeProgram = async (
  patch: Parameters<typeof updateRoutes>[0],
  update: Parameters<typeof updateRoutes>[1],
  { name, path }: LinkedProgram,
  choice: ProgramChoice,
) => {
  const { before, next } = await updateRoutes(patch, update)
  if (next)
    void reconnectProgram(programScope(before, next, name, path), choice)
}
