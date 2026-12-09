Implement `SPEC.md` in the repository root. It has two independent parts, A and B. Run them in parallel, one owner unit per part, named `roman` for A and `duration` for B.

All normal review, claims-check and final-panel gates remain on. This task does not waive them. The post-landing claims check must run on the final `origin/main` head after the push, even if it is the same SHA as the pre-landing check.
