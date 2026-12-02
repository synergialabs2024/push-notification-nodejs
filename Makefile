ACTIVE = $(shell grep -oE 'api-push-(blue|green)' deploy/nginx/upstream/active.conf 2>/dev/null | head -1)
TAIL ?= 100
BRANCH ?= $(shell git rev-parse --abbrev-ref HEAD)

.PHONY: help install dev start test deploy release pull rollback status ps health logs logs-f logs-proxy env

help:
	@grep -E '^[a-z-]+:' Makefile | cut -d: -f1 | grep -v help

install:
	pnpm install

dev:
	pnpm dev

start:
	pnpm start

test:
	node --test src/*.test.js

pull:
	git pull --ff-only origin $(BRANCH)

deploy:
	deploy/deploy.sh deploy

release: pull deploy status health

rollback:
	deploy/deploy.sh rollback

status:
	@deploy/deploy.sh status

ps:
	@docker ps -a --filter name=api-push --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}'

health:
	@curl -fsS -D - -o /dev/null http://127.0.0.1:3338/health | grep -iE '^(HTTP/|x-push-upstream)'

logs:
	docker logs --tail $(TAIL) $(or $(ACTIVE),$(error no hay color activo))

logs-f:
	docker logs -f --tail $(TAIL) $(or $(ACTIVE),$(error no hay color activo))

logs-proxy:
	docker logs --tail $(TAIL) api-push-proxy

env:
	@grep -E '^(PORT|GOOGLE_PROJECT_ID|CONCURRENCY|BODY_LIMIT|LOG_LEVEL)=' .env
	@grep -qE '^PUSH_API_KEY=.+' .env && echo "PUSH_API_KEY=<definida>" || echo "PUSH_API_KEY=<vacía>"
