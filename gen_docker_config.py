import secrets
import string

def generate_password(length=16):
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for i in range(length))

redis_password = generate_password()
mysql_password = generate_password()
mysql_root_password = generate_password()

compose_content = f"""version: '3.8'

services:
  redis:
    image: redis:latest
    container_name: redis-server
    command: redis-server --requirepass {redis_password}
    ports:
      - "4379:6379"
    restart: always
    volumes:
      - ./redis_data:/data

  mysql:
    image: mysql:8.0
    container_name: mysql-server
    environment:
      MYSQL_ROOT_PASSWORD: {mysql_root_password}
      MYSQL_USER: appuser
      MYSQL_PASSWORD: {mysql_password}
      MYSQL_DATABASE: appdb
    ports:
      - "4306:3306"
    restart: always
    volumes:
      - ./mysql_data:/var/lib/mysql

"""

print(f"Redis Password: {redis_password}")
print(f"MySQL Root Password: {mysql_root_password}")
print(f"MySQL User Password: {mysql_password}")

with open("docker-compose.yml", "w") as f:
    f.write(compose_content)

with open("passwords.txt", "w") as f:
    f.write(f"Redis Password: {redis_password}\n")
    f.write(f"MySQL Root Password: {mysql_root_password}\n")
    f.write(f"MySQL User Password: {mysql_password}\n")
