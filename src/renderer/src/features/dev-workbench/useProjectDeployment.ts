import { useCallback, useState } from 'react'
import type { DevDeploy, DevTarget } from '../../../../shared/dev-workbench'
import { api } from './dev-workbench-ui'
import { samePath } from './project-path'
import type { ResolveProjectEnvironment, RunWorkbenchAction } from './useWorkbenchActionRunner'

export function useProjectDeployment(
  activePath: string | null,
  deploys: readonly DevDeploy[] | undefined,
  envFor: ResolveProjectEnvironment,
  runAction: RunWorkbenchAction,
) {
  const [skipBuild, setSkipBuild] = useState(false)
  const lastDeploy = deploys?.find((record) => samePath(record.path, activePath)) ?? null

  const deployProject = useCallback(
    (target: DevTarget): void => {
      if (!activePath) return
      void runAction(
        'deploy',
        async () => {
          const env = await envFor(activePath)
          return api().request('/deploy', 'POST', {
            path: activePath,
            target: target.id,
            skipBuild,
            env,
          })
        },
        '已开始部署',
      )
    },
    [activePath, envFor, runAction, skipBuild],
  )

  return { lastDeploy, skipBuild, setSkipBuild, deployProject }
}
