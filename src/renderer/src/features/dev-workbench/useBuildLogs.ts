import { useEffect, useMemo, useRef, useState } from 'react'
import type { DevJob } from '../../../../shared/dev-workbench'
import { samePath } from './project-path'

export function selectBuildJobs(jobs: readonly DevJob[], path: string | null, selectedMavenId: string | null) {
  const projectJobs = jobs.filter((job) => job.kind === 'build' && samePath(path, job.path))
  return {
    buildJob: projectJobs.find((job) => !job.goal),
    mavenJob: projectJobs.find((job) => job.goal && job.id === selectedMavenId)
      ?? projectJobs.find((job) => job.goal),
    runningJob: projectJobs.find((job) => job.status === 'running'),
  }
}

const NO_JOBS: readonly DevJob[] = []
const NO_LINES: readonly string[] = []

function outputLines(output: string | undefined): readonly string[] {
  return output ? output.split(/\r?\n/) : NO_LINES
}

export function useBuildLogs(
  jobs: readonly DevJob[] | undefined,
  path: string | null,
  openLog: (tab: 'build' | 'task') => void,
) {
  const [selectedMavenId, setSelectedMavenId] = useState<string | null>(null)
  const autoOpened = useRef(new Set<string>())
  const { buildJob, mavenJob, runningJob } = useMemo(
    () => selectBuildJobs(jobs ?? NO_JOBS, path, selectedMavenId),
    [jobs, path, selectedMavenId],
  )

  useEffect(() => {
    if (!jobs) return
    const retained = new Set(jobs.map((job) => job.id))
    for (const id of autoOpened.current) {
      if (!retained.has(id)) autoOpened.current.delete(id)
    }
    if (selectedMavenId && !retained.has(selectedMavenId)) setSelectedMavenId(null)
    if (!runningJob || autoOpened.current.has(runningJob.id)) return
    autoOpened.current.add(runningJob.id)
    if (runningJob.goal) setSelectedMavenId(runningJob.id)
    openLog(runningJob.goal ? 'task' : 'build')
  }, [jobs, runningJob, selectedMavenId, openLog])

  const buildLogs = useMemo(() => outputLines(buildJob?.output), [buildJob?.output])
  const taskOutputLogs = useMemo(() => outputLines(mavenJob?.output), [mavenJob?.output])

  return { buildRunning: buildJob?.status === 'running', mavenJob, buildLogs, taskOutputLogs }
}
