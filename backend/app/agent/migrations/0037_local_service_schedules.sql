-- Settings can now hold several local services. A schedule pinned to the only one that existed keeps using it.
UPDATE scheduled_tasks SET model_provider = 'local:default' WHERE model_provider = 'local';
