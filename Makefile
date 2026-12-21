include puddle.mk
ACCEPTED_WARNINGS = deno-command

.PHONY: test
test: ## Run every extension test
	$(DENO) test --allow-read --allow-write --allow-env --allow-run extensions/models/
