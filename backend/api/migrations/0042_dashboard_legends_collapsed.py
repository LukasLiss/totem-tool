# Dashboard setting: the graph widgets' legends start collapsed (default: yes).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("api", "0041_dashboard_pills_collapsed"),
    ]

    operations = [
        migrations.AddField(
            model_name="dashboard",
            name="legends_collapsed",
            field=models.BooleanField(default=True),
        ),
    ]
