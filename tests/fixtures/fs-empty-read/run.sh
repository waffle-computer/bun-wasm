# Standard input stays open and has nothing: a read of no bytes must not wait for it.
sh -c 'echo $$ > writer; exec sleep 1000' | { bun index.js; echo $? > status; kill "$(cat writer)"; }
exit "$(cat status)"
