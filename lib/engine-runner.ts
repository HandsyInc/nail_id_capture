import { spawn } from "child_process";
import path from "path";

/**
 * Default location of the frozen engine file, matching the path this was
 * verified against locally. Override with ENGINE_SCRIPT_PATH if it moves.
 */
const DEFAULT_ENGINE_PATH =
  "/Users/staceywelton/Desktop/Engine Beta v1.0 - Frozen Prospective Pipeline/engine_beta_v1_decision_spec.py";

const RUNNER_SCRIPT_PATH = path.join(process.cwd(), "engine-runner", "run_engine.py");

export type EngineFingerValues = {
  L_mm: number;
  Wmax_mm: number;
  W25: number;
  W50: number;
  W75: number;
  W100: number;
  h_c: number | null;
};

export type EnginePathwayCandidate = {
  construction: "Natural" | "Sculpted";
  size: string;
  neighbourhood: string;
  band: string;
  min_margin: number;
  W100_margin: number;
  z_star: number;
  hcT: number;
  surplus: number | null;
  viable: boolean;
};

export type EngineFingerResult = {
  /** True for a finger the founder marked unavailable/excluded — every
   * other field below is absent and the frozen engine was never called for
   * this finger at all. */
  excluded?: boolean;
  reason?: string;
  recommendation?: string;
  recommended_size?: string | null;
  reason_code?: string;
  detail?: string;
  natural_pathways?: EnginePathwayCandidate[];
  sculpted_pathways?: EnginePathwayCandidate[];
  /** Only present when reason_code === 'MEASUREMENT_TIE'. The two specific
   * candidates the frozen engine found tied — recovered from its own
   * already-returned pathway lists, not a reimplementation of its logic. */
  tied_candidates?: {
    Natural: { size: string; construction: "Natural" };
    Sculpted: { size: string; construction: "Sculpted" };
  } | null;
};

export type EngineRunResult = {
  engineIdentifier: string;
  engineFileSha256: string;
  enginePath: string;
  results: Record<string, EngineFingerResult>;
};

/**
 * Spawns the standalone engine-runner script, which loads the frozen engine
 * file fresh via importlib (never edits it) and injects the approved
 * snapshot's values under app-specific keys before calling the unmodified
 * predict_finger_shape(). Pure stdlib on the Python side — no SAM2/torch/venv
 * dependency, deliberately separate from nail-measure-service.
 */
export async function runFrozenEngine(
  participantKey: string,
  shape: "Almond" | "Coffin" | "Stiletto",
  fingerValues: Record<string, EngineFingerValues>,
  excludedFingers: string[] = [],
  /** Optional HAND_FINGER -> frozen file's own finger_id, only when the
   * injected values are a known embedded participant's real HGL data (see
   * run_engine.py for why this matters — LMM_FLAG propagation). */
  canonicalKeys?: Record<string, string>
): Promise<EngineRunResult> {
  const enginePath = process.env.ENGINE_SCRIPT_PATH ?? DEFAULT_ENGINE_PATH;

  const payload = JSON.stringify({
    participantKey,
    enginePath,
    shape,
    fingerValues,
    excludedFingers,
    canonicalKeys,
  });

  return new Promise((resolve, reject) => {
    const proc = spawn("python3", [RUNNER_SCRIPT_PATH]);
    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));

    proc.on("error", (err) => reject(new Error(`Failed to spawn engine runner: ${err.message}`)));

    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Engine runner exited ${code}: ${stderr.trim() || "no stderr"}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as EngineRunResult);
      } catch (err) {
        reject(new Error(`Engine runner produced invalid JSON: ${String(err)}\nstdout: ${stdout}`));
      }
    });

    proc.stdin.write(payload);
    proc.stdin.end();
  });
}
