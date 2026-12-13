# SlimEmu GitHub Action

Run fast (~2s snapshot restore), headless Android emulators in GitHub Actions with automatic KVM & `vhost-vsock` setup, two-tier image & golden snapshot caching, and parallel test sharding.

## Linux Runner Requirements

On Linux KVM runners (`ubuntu-24.04`, self-hosted KVM runners), `crosvm` requires read/write access to both `/dev/kvm` and `/dev/vhost-vsock` (used for ADB `:5555` and agent `:7000` vsock bridges). When `enable-kvm: true` (the default), the action automatically loads `vhost_vsock` if needed and configures read/write access to both `/dev/kvm` and `/dev/vhost-vsock`.

## Quick Start (Single Emulator + Snapshot Cache)

```yaml
jobs:
  android-test:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4

      - uses: mrmike/slimemu-action@v1
        with:
          image: android-36
          ram: 1024
          script: ./gradlew connectedDebugAndroidTest --no-daemon
```

On the first run, the action pulls the `android-36` image, prewarms a golden snapshot, and saves both to GitHub Actions cache. Subsequent runs restore from the warm snapshot in **~2–3 seconds**.

## Parallel Test Sharding on a Single Runner (`instances > 1`)

### Built-in Parallel Shard Fan-Out (`shard-mode: parallel`)

Boot `N` isolated emulators on one runner and execute `script` concurrently once per emulator with `ANDROID_SERIAL`, `SLIM_EMU_SHARD_INDEX` (`0..N-1`), and `SLIM_EMU_SHARD_TOTAL` (`N`):

```yaml
- uses: mrmike/slimemu-action@v1
  with:
    image: android-36
    instances: 4
    shard-mode: parallel
    ram: 1024
    script: |
      ./gradlew connectedDebugAndroidTest --no-daemon \
        -Pandroid.testInstrumentationRunnerArguments.numShards=$SLIM_EMU_SHARD_TOTAL \
        -Pandroid.testInstrumentationRunnerArguments.shardIndex=$SLIM_EMU_SHARD_INDEX
```

### Multi-Device Runners (`shard-mode: shared`)

For tools that distribute shards across all connected ADB devices automatically (**Marathon**, **Flank**, **Composer**, **Fork**):

```yaml
- uses: mrmike/slimemu-action@v1
  with:
    image: android-36
    instances: 4
    shard-mode: shared
    script: marathon --analyticsTracking false
```

## Sub-Actions

### `mrmike/slimemu-action/start@v1` (Multi-Step Workflow + Automatic `post:` Cleanup)

Keep one or more leased emulators running across multiple workflow steps (`ANDROID_SERIAL`, `SLIM_EMU_LEASE_ID`, `SLIM_EMU_AGENT_SOCKET`, `SLIM_EMU_SERIALS`, and `SLIM_EMU_LEASES_JSON` are exported automatically), with guaranteed teardown and log upload in `post:`:

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: mrmike/slimemu-action/start@v1
    with:
      image: android-36
  - run: ./gradlew assembleDebug assembleDebugAndroidTest
  - run: adb install -r app/build/outputs/apk/debug/app-debug.apk
  - run: ./gradlew connectedDebugAndroidTest --no-daemon
```

### `mrmike/slimemu-action/setup@v1` (Install + Cache Only)

Install `slim-emu`, `slim-emud`, and bundled `crosvm` / `slim-emu-vz`, pull & cache an image, and optionally prewarm the golden snapshot (great for scheduled cache-warming jobs or custom MCP/agent workflows):

```yaml
- uses: mrmike/slimemu-action/setup@v1
  with:
    image: android-36
    prewarm: true
```

## License

Apache-2.0 — see [LICENSE](LICENSE).
