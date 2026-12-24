from server.api import Settings, create_app

app = create_app(Settings.from_environment())
