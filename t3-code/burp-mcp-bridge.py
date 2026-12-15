#!/usr/bin/env python3
"""Expose Burp's legacy SSE tools over stdio, with one initialization per side.

Uses the MCP SDK already installed in the local Kali MCP environment. Unlike the
old Java proxy, this bridge does not forward Pi's initialize request to an
upstream session that has already been initialized.
"""

import asyncio
from datetime import timedelta

from mcp import ClientSession, types
from mcp.client.sse import sse_client
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server


async def main():
    async with sse_client("http://127.0.0.1:9876", timeout=10) as (read, write):
        async with ClientSession(
            read, write, read_timeout_seconds=timedelta(seconds=60)
        ) as upstream:
            initialized = await upstream.initialize()
            server = Server(
                "burp-pi-bridge", version="1.0.0",
                instructions=initialized.instructions,
            )

            async def forward(request):
                # Preserve tool results, errors, metadata and pagination without
                # converting content or inspecting captured traffic.
                context = server.request_context
                token = context.meta.progressToken if context.meta else None

                async def progress(value, total, message):
                    if token is not None:
                        await context.session.send_progress_notification(
                            token, value, total, message
                        )

                # Received request models retain JSON-RPC envelope extras;
                # the upstream session supplies its own id and jsonrpc fields.
                forwarded = type(request).model_validate(
                    request.model_dump(exclude={"id", "jsonrpc"}, exclude_none=True)
                )
                return await upstream.send_request(
                    types.ClientRequest(forwarded), types.ServerResult,
                    progress_callback=progress if token is not None else None,
                )

            server.request_handlers[types.ListToolsRequest] = forward
            server.request_handlers[types.CallToolRequest] = forward
            # Advertise only the tool interface this bridge forwards. SDK handles
            # stdio initialization, ping and cancellation independently of SSE.
            async with stdio_server() as (stdin, stdout):
                await server.run(
                    stdin, stdout, server.create_initialization_options()
                )


if __name__ == "__main__":
    asyncio.run(main())
