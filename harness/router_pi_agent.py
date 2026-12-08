"""Harbor agent: Harbor's built-in Pi agent plus the copperline-router extension.

Used for configuration "Best". Configurations A and B use Harbor's built-in
`pi` agent unchanged, pinned to one model.

    harbor run -d <swe-rebench dataset> -i <task id> \
        --agent harness.router_pi_agent:RouterPiAgent \
        --model copperline/auto --ak version=1.8.0

What it adds to the built-in agent:
  * install(): uploads plugin/ and policy.yaml into the task container and installs
    the plugin's one runtime dependency (yaml).
  * CLI flags: `--extension <plugin>/src/index.ts`, so Pi loads the router.
  * Environment for Pi: ROUTER_ENGINE, ROUTER_POLICY, ROUTER_TRACE_DIR (inside the
    agent log dir, so Harbor copies the traces into trial_dir/agent/router-traces),
    PI_VERSION, HARBOR_TRIAL_NAME, and the provider keys the policy's models need,
    passed as environment variables, never on the command line.
"""

from __future__ import annotations

import os
import shlex
from pathlib import Path

from harbor.agents.installed.pi import Pi

REPO = Path(__file__).resolve().parent.parent
REMOTE_ROOT = "/tmp/copperline-router"
REMOTE_EXT = f"{REMOTE_ROOT}/plugin/src/index.ts"
REMOTE_POLICY = f"{REMOTE_ROOT}/policy.yaml"
# Keys the models in policy.yaml may need. Only those set on the host are passed.
PROVIDER_KEYS = ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY")


class RouterPiAgent(Pi):
    @staticmethod
    def name() -> str:
        return "pi-copperline-router"

    async def install(self, environment) -> None:  # type: ignore[override]
        await super().install(environment)
        await environment.upload_dir(REPO / "plugin" / "src", f"{REMOTE_ROOT}/plugin/src")
        await environment.upload_file(REPO / "plugin" / "package.json", f"{REMOTE_ROOT}/plugin/package.json")
        await environment.upload_file(REPO / "policy.yaml", REMOTE_POLICY)
        await self.exec_as_agent(
            environment,
            command=(
                ". ~/.nvm/nvm.sh; "
                f"cd {shlex.quote(REMOTE_ROOT)}/plugin && "
                "npm install --ignore-scripts --omit=dev --no-audit --no-fund yaml@2 >/dev/null && "
                "pi --version"
            ),
        )

    def build_cli_flags(self) -> str:
        base = super().build_cli_flags()
        return f"{base} --extension {shlex.quote(REMOTE_EXT)}".strip()

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):  # type: ignore[override]
        merged = dict(env or {})
        merged.update(
            {
                "ROUTER_ENGINE": os.environ.get("ROUTER_ENGINE", "rules"),
                "ROUTER_POLICY": REMOTE_POLICY,
                "ROUTER_TRACE_DIR": str(self.environment_logs_dir / "router-traces"),
                "PI_VERSION": self._version or "latest",
                "HARBOR_TRIAL_NAME": os.environ.get("HARBOR_TRIAL_NAME", self.logs_dir.parent.name),
            }
        )
        for k in PROVIDER_KEYS:
            if os.environ.get(k) and k not in merged:
                merged[k] = os.environ[k]
        return await super().exec_as_agent(environment, command, env=merged, cwd=cwd, timeout_sec=timeout_sec)
