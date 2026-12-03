.PHONY: check build test lint typecheck bench

check: typecheck lint test build

build:
	npm run build

test:
	npm test

lint:
	npm run lint

typecheck:
	npm run typecheck

bench: build
	bench/bench.sh
