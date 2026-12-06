import { useCallback } from 'react'
import type { MavenGoal } from '../../../../shared/dev-workbench'
import { api } from './dev-workbench-ui'
import type { ResolveProjectEnvironment, RunWorkbenchAction } from './useWorkbenchActionRunner'

export function useBuildActions(envFor: ResolveProjectEnvironment, runAction: RunWorkbenchAction) {
  const buildProjectAt = useCallback(
    (path: string): void => {
      if (!path) return
      void runAction(
        'build',
        async () => {
          const env = await envFor(path)
          return api().request('/build', 'POST', { path, env })
        },
        '已开始构建',
      )
    },
    [envFor, runAction],
  )

  const mavenGoalAt = useCallback(
    (path: string, goal: MavenGoal): void => {
      if (!path) return
      void runAction(
        `maven-${goal}`,
        async () => {
          const env = await envFor(path)
          return api().request('/maven', 'POST', { path, goal, env })
        },
        goal === 'clean' ? 'Maven clean 已开始' : 'Maven install 已开始',
      )
    },
    [envFor, runAction],
  )

  return { buildProjectAt, mavenGoalAt }
}
