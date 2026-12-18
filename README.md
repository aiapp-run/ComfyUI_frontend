# ComfyUI Frontend (aiapp-run fork)

This repository is the public corresponding-source fork of the **ComfyUI web frontend**, maintained under GNU `GPL-3.0-only` by the [aiapp-run](https://github.com/aiapp-run) organization for use with `aiapp-comfyui`.

## Fork Relationship

- **Upstream project:** [Comfy-Org/ComfyUI_frontend](https://github.com/Comfy-Org/ComfyUI_frontend)
- **Upstream package:** [`@comfyorg/comfyui-frontend`](https://www.npmjs.com/package/@comfyorg/comfyui-frontend)
- **Base release:** `v1.62.3`
- **License:** GNU General Public License v3.0 only (`GPL-3.0-only`)

## Differences from Upstream `v1.62.3`

This fork keeps the delta over upstream `v1.62.3` minimal and isolated to three changes:

1. **Font rights cleanup (`PPFormula` → `Inter`)**: Removes proprietary `PPFormula` `.woff2` font files from `src/platform/cloud/onboarding/assets/fonts/` and points `--font-formula` / onboarding font CSS to `Inter`.
2. **Bootstrap failure surfacing & bounded startup reads**: Surfaces `bootstrapStore` and initial router failures instead of hanging on `#splash-loader`, and bounds `/api/users` response reads with schema validation in `packages/api-client/src/ComfyApi.ts`.
3. **`aiapp-comfyui` editor session & `comfy-frame/1` bridge**: Supports `eds_*` editor session propagation (`packages/api-client/src/editorSessionUrl.ts`), `/api/editor-launch` startup workflow loading (`useEditorLaunchWorkflow.ts`), and the iframe `comfy-frame/1` `postMessage` bridge (`src/extensions/core/aiappFrameBridge.ts`).

## Reproducible Build

```bash
pnpm install --frozen-lockfile
pnpm build
```

The production `localhost` bundle is emitted to `dist/`.
