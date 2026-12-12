# Dashboard setting: the widgets' filter pills only show on hover (default: yes).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("api", "0042_dashboard_legends_collapsed"),
    ]

    operations = [
        migrations.AddField(
            model_name="dashboard",
            name="filter_pills_on_hover",
            field=models.BooleanField(default=True),
        ),
    ]
