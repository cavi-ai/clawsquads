#!/bin/sh
IFS= read -r request || exit 1
exec 0<&-
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05"}}'
exec sleep 5
