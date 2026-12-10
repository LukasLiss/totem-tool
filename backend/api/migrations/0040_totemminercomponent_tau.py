# The TOTeM miner widget's preselected τ (default: the value it always had).

import django.core.validators
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("api", "0039_merge_20261112_1200"),
    ]

    operations = [
        migrations.AddField(
            model_name="totemminercomponent",
            name="tau",
            field=models.FloatField(
                default=0.8,
                validators=[
                    django.core.validators.MinValueValidator(0.0),
                    django.core.validators.MaxValueValidator(1.0),
                ],
            ),
        ),
    ]
