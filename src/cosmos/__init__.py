"""cosmos: a self-hosted sharing platform for eval runs."""

__version__ = "2.0.0.dev0"
"""The package version (PEP 440). A release tag `vX.Y.Z` must match it: release.yml checks."""

MIN_CLI_VERSION = "2.0.0"
"""The oldest CLI this server supports (`min_cli` in /healthz and /api/me); older ones warn their user.
Raise it when the upload protocol changes in a way older CLIs get wrong."""
