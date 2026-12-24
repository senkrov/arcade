import { handleScoreApiRequest } from './scoreEngine';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        if (!env.DB) {
          console.error(
            JSON.stringify({
              message: 'D1 binding DB missing on Worker',
              path: url.pathname,
            }),
          );
          return new Response(JSON.stringify({ error: 'Score database unavailable' }), {
            status: 503,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          });
        }

        const apiResponse = await handleScoreApiRequest(request, env.DB, {
          signingSecret: env.SCORE_SIGNING_SECRET,
          waitUntil: (promise) => ctx.waitUntil(promise),
        });

        if (apiResponse) {
          return apiResponse;
        }

        return new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }

      return env.ASSETS.fetch(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: 'worker unhandled error',
          method: request.method,
          path: url.pathname,
          error: message,
        }),
      );
      return new Response(JSON.stringify({ error: 'Internal server error' }), {
        status: 500,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
  },
} satisfies ExportedHandler<Env>;
