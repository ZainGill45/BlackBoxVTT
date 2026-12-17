import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawingPreviewUpdate } from '../../../../shared/network';
import type { SceneTransformPreviewDelta } from '../../../../shared/scenes';
import type { CampaignSceneService } from '../../../../main/campaignTable/sceneService';
import type { HostClient } from '../../../../main/network/hostClient';
import { HostSceneRealtime } from '../../../../main/network/hostSceneRealtime';
import { decodeTransformPreview } from '../../../../main/network/sceneRealtimeProtocol';
import { FrameDecoder } from '../../../../main/network/tcpProtocol';
import { udpMessageTypes } from '../../../../main/network/udpProtocol';
import { makeScene, testCampaignId } from '../../../support/scenes';

const operationId = '99999999-9999-4999-8999-999999999999';
const sceneId = '11111111-1111-4111-8111-111111111111';
const transformOperationId = '77777777-7777-4777-8777-777777777777';

function readyClient(id: string): HostClient & { socket: { write: ReturnType<typeof vi.fn> } } {
  return {
    socket: { write: vi.fn(() => true) },
    state: 'ready',
    udpRecoveryStartedAt: null,
    user: { id, username: `Player ${id.slice(0, 4)}` },
  } as unknown as HostClient & { socket: { write: ReturnType<typeof vi.fn> } };
}

/** The TCP message types the host wrote to one client, in order. */
function tcpMessageTypes(
  client: ReturnType<typeof readyClient>,
): string[] {
  const decoder = new FrameDecoder();
  return client.socket.write.mock.calls.flatMap(([chunk]) =>
    decoder.push(chunk as Buffer).map((envelope) => envelope.type),
  );
}

function transformRealtime(clients: HostClient[], transformPreviewRate = 32) {
  const sendUdp = vi.fn();
  const events = {
    onDrawingPreview: vi.fn(),
    onMapPing: vi.fn(),
    onMeasurementUpdate: vi.fn(),
    onShapePreview: vi.fn(),
    onTransformCancelled: vi.fn(),
    onTransformPreview: vi.fn(),
    onTransformStarted: vi.fn(),
  };
  const realtime = new HostSceneRealtime({
    campaignId: testCampaignId,
    clients: new Set(clients),
    events,
    scenes: {
      cancelTransform: vi.fn(),
      readActiveScene: vi.fn(async () =>
        makeScene({
          id: sceneId,
          mapImage: {
            assetId: '66666666-6666-4666-8666-666666666666',
            height: 100,
            rotation: 0,
            width: 200,
            x: 0,
            y: 0,
          },
        }),
      ),
      refreshTransform: vi.fn(),
    } as unknown as CampaignSceneService,
    sendUdp,
    transformPreviewRate,
  });
  return { events, realtime, sendUdp };
}

function startDrag(realtime: HostSceneRealtime, source: HostClient) {
  return realtime.broadcastTransformStarted(
    {
      campaignId: testCampaignId,
      kind: 'move',
      operationId: transformOperationId,
      pivotX: 0,
      pivotY: 0,
      revision: 0,
      sceneId,
      startingTransforms: [],
      targets: ['canonical-map'],
    },
    source,
  );
}

function movePreview(dx: number): SceneTransformPreviewDelta {
  return {
    campaignId: testCampaignId,
    dx,
    dy: 0,
    operationId: transformOperationId,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
  };
}

/** The drag offsets the host relayed over UDP to one client, in order. */
function relayedOffsets(
  sendUdp: ReturnType<typeof vi.fn>,
  client: HostClient,
): number[] {
  return sendUdp.mock.calls
    .filter(
      ([target, type]) =>
        target === client && type === udpMessageTypes.transformPreview,
    )
    .map(([, , payload]) => decodeTransformPreview(payload as Buffer).dx);
}

function drawingPreview(sequence: number): DrawingPreviewUpdate {
  return {
    active: true,
    campaignId: testCampaignId,
    closed: false,
    kind: 'freeform',
    layer: 'map',
    operationId,
    points: [{ x: 100 + sequence, y: 100 }],
    sceneId: '11111111-1111-4111-8111-111111111111',
    sequence,
    start: sequence - 1,
    style: {
      edge: 'hard',
      fillColor: '#ffffff',
      fillEnabled: false,
      fillOpacity: 0.25,
      hardness: 1,
      strokeColor: '#ffffff',
      strokeOpacity: 1,
      strokeWidth: 12,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('HostSceneRealtime', () => {
  it('coalesces GM drawing UDP previews at the configured update rate', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T00:00:00.000Z'));
    const client = {
      state: 'ready',
      udpRecoveryStartedAt: null,
      user: {
        id: '88888888-8888-4888-8888-888888888888',
        username: 'Player',
      },
    } as HostClient;
    const sendUdp = vi.fn();
    const realtime = new HostSceneRealtime({
      campaignId: testCampaignId,
      clients: new Set([client]),
      events: {
        onDrawingPreview: vi.fn(),
        onMapPing: vi.fn(),
        onMeasurementUpdate: vi.fn(),
        onShapePreview: vi.fn(),
        onTransformCancelled: vi.fn(),
        onTransformPreview: vi.fn(),
        onTransformStarted: vi.fn(),
      },
      scenes: {
        readActiveScene: vi.fn(async () => makeScene()),
      } as unknown as CampaignSceneService,
      sendUdp,
      transformPreviewRate: 32,
    });

    await realtime.broadcastDrawingPreview(drawingPreview(1));
    await realtime.broadcastDrawingPreview(drawingPreview(2));
    await realtime.broadcastDrawingPreview(drawingPreview(3));
    await vi.advanceTimersByTimeAsync(0);
    expect(sendUdp).toHaveBeenCalledTimes(1);
    expect(sendUdp).toHaveBeenLastCalledWith(
      client,
      udpMessageTypes.serverDrawingPreview,
      expect.any(Buffer),
    );

    await vi.advanceTimersByTimeAsync(31);
    expect(sendUdp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sendUdp).toHaveBeenCalledTimes(2);

    realtime.reset();
  });

  it('relays a player drag to the rest of the table without echoing it back to that player', async () => {
    const dragging = readyClient('88888888-8888-4888-8888-888888888888');
    const watching = readyClient('55555555-5555-4555-8555-555555555555');
    const { events, realtime, sendUdp } = transformRealtime([
      dragging,
      watching,
    ]);

    await startDrag(realtime, dragging);
    realtime.broadcastTransformPreview(movePreview(10), dragging);

    expect(tcpMessageTypes(watching)).toEqual([
      'server.scene_transform_started',
    ]);
    expect(tcpMessageTypes(dragging)).toEqual([]);
    expect(relayedOffsets(sendUdp, watching)).toEqual([10]);
    expect(relayedOffsets(sendUdp, dragging)).toEqual([]);
    expect(events.onTransformPreview).toHaveBeenCalledWith(
      expect.objectContaining({ dx: 10, operationId: transformOperationId }),
    );

    realtime.reset();
  });

  it('relays the newest drag position held inside the rate window instead of dropping it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T00:00:00.000Z'));
    const dragging = readyClient('88888888-8888-4888-8888-888888888888');
    const watching = readyClient('55555555-5555-4555-8555-555555555555');
    const { realtime, sendUdp } = transformRealtime([dragging, watching], 32);

    await startDrag(realtime, dragging);
    realtime.broadcastTransformPreview(movePreview(10), dragging);
    realtime.broadcastTransformPreview(movePreview(20), dragging);
    // The drag pauses here: nothing else arrives after this position.
    realtime.broadcastTransformPreview(movePreview(30), dragging);
    expect(relayedOffsets(sendUdp, watching)).toEqual([10]);

    await vi.advanceTimersByTimeAsync(32);
    expect(relayedOffsets(sendUdp, watching)).toEqual([10, 30]);
    await vi.advanceTimersByTimeAsync(200);
    expect(relayedOffsets(sendUdp, watching)).toEqual([10, 30]);

    realtime.reset();
  });

  it('does not relay a held drag position after the drag is committed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T00:00:00.000Z'));
    const dragging = readyClient('88888888-8888-4888-8888-888888888888');
    const watching = readyClient('55555555-5555-4555-8555-555555555555');
    const { realtime, sendUdp } = transformRealtime([dragging, watching], 32);

    await startDrag(realtime, dragging);
    realtime.broadcastTransformPreview(movePreview(10), dragging);
    realtime.broadcastTransformPreview(movePreview(20), dragging);
    await realtime.broadcastActiveScene();
    await vi.advanceTimersByTimeAsync(200);

    expect(relayedOffsets(sendUdp, watching)).toEqual([10]);

    realtime.reset();
  });
});
