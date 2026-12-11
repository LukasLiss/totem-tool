# Dashboard setting: the graph widgets' control pills start collapsed
# (default: expanded, as they always were).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("api", "0040_totemminercomponent_tau"),
    ]

    operations = [
        migrations.AddField(
            model_name="dashboard",
            name="pills_collapsed",
            field=models.BooleanField(default=False),
        ),
    ]
