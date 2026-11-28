.PHONY: check build test lint typecheck

check: typecheck lint test build

build:
	npm run build

test:
	npm test

lint:
	npm run lint

typecheck:
	npm run typecheck
